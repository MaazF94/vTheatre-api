/**
 * The screening phase machine and position math (docs/domain-model.md §I).
 *
 * Everything here is a pure function of `now` and the screening/presentation
 * rows — phase is derived, never stored. No `Date.now()`, no I/O, no globals.
 * Callers pass `now` explicitly so the same code runs identically on the server
 * (authoritative) and on the client (seeded from a clock-sync sample, §clock-sync.ts).
 */

import type { Phase, Presentation, Screening } from "./types.js";

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

interface Boundary {
  phase: Phase;
  /** Milliseconds relative to T = screening.startsAt. This is when `phase` BEGINS. */
  atMs: number;
}

/**
 * The six boundaries derivable from the presentation alone, in order. `SCHEDULED`
 * has no entry — it is everything before the first one — and `DRAFT`/`CANCELED`
 * come from `screening.status`, never from time. `ENDED` is not here: it depends
 * on `screening.postshowDurationS` too, so it is computed separately by
 * `endedAtMs` below, every time, alongside these.
 *
 * feature_start_offset_ms is the defining identity (feature_start_offset_ms ===
 * doors_open_offset_s × 1000): position 0 of the presentation is doors open, so
 * the distance from doors to the feature is exactly the distance from doors to T.
 */
function computePresentationBoundaries(presentation: Presentation): readonly Boundary[] {
  const { houseClosingDurationMs, preshowDurationMs, featureStartOffsetMs, featureDurationMs, creditsStartFromFeatureMs } =
    presentation;

  return [
    { phase: "DOORS_OPEN", atMs: -featureStartOffsetMs },
    { phase: "HOUSE_CLOSING", atMs: -(houseClosingDurationMs + preshowDurationMs) },
    { phase: "PRESHOW", atMs: -preshowDurationMs },
    { phase: "FEATURE", atMs: 0 },
    { phase: "CREDITS", atMs: creditsStartFromFeatureMs },
    { phase: "POSTSHOW", atMs: featureDurationMs },
  ];
}

/**
 * `postshow_duration_s` is authored in seconds; every domain computation is in
 * milliseconds (docs/domain-model.md §I: "the fix is a rule, not two patches").
 * Converted once, here, at the edge.
 */
function endedAtMs(screening: Screening, presentation: Presentation): number {
  return presentation.featureDurationMs + screening.postshowDurationS * 1000;
}

/**
 * Derive the current phase from server time and the screening/presentation rows.
 * A materialized `status` column exists only for draft/published/canceled — every
 * other phase is computed here, on every call, from scratch. This is what makes
 * desynchronization impossible: there is no stored phase to disagree with time.
 *
 * Boundary convention: each comparison is strict `<`, so a transition instant
 * belongs to the *new* phase (e.g. at exactly T+0, phase is FEATURE, not PRESHOW —
 * "a timeline offset, not a switch").
 */
export function derivePhase(screening: Screening, presentation: Presentation, now: Date): Phase {
  if (screening.status === "canceled") return "CANCELED";
  if (screening.status === "draft") return "DRAFT";

  const deltaMs = now.getTime() - screening.startsAt.getTime();
  const boundaries = computePresentationBoundaries(presentation);
  const ended = endedAtMs(screening, presentation);

  if (deltaMs < boundaries[0]!.atMs) return "SCHEDULED";
  if (deltaMs < boundaries[1]!.atMs) return "DOORS_OPEN";
  if (deltaMs < boundaries[2]!.atMs) return "HOUSE_CLOSING";
  if (deltaMs < boundaries[3]!.atMs) return "PRESHOW";
  if (deltaMs < boundaries[4]!.atMs) return "FEATURE";
  if (deltaMs < boundaries[5]!.atMs) return "CREDITS";
  if (deltaMs < ended) return "POSTSHOW";
  return "ENDED";
}

/**
 * The authoritative playback position. The client never computes the position it
 * is allowed to see — every grant and every heartbeat returns this, computed
 * server-side (docs/architecture.md §D.5).
 *
 * Pure arithmetic, defined for any `now`: it is the caller's job (via
 * `canStartPlayback` / `canRenewLicense`) to decide *whether* a grant should be
 * issued at all. This function only ever answers *where*.
 */
export function presentationPositionMs(screening: Screening, presentation: Presentation, now: Date): number {
  const deltaMs = now.getTime() - screening.startsAt.getTime();
  return clamp(deltaMs + presentation.featureStartOffsetMs, 0, presentation.presentationDurationMs);
}

/**
 * The next time-derived phase transition, for client-side prediction (the client
 * may animate toward it, but a heartbeat's `phase` always wins on arrival).
 * `null` when there is no further automatic transition: a draft has not been
 * published, a canceled screening is terminal, and an ended screening is terminal.
 */
export function nextTransition(screening: Screening, presentation: Presentation, now: Date): { phase: Phase; at: Date } | null {
  if (screening.status !== "published") return null;

  const deltaMs = now.getTime() - screening.startsAt.getTime();
  const boundaries: readonly Boundary[] = [
    ...computePresentationBoundaries(presentation),
    { phase: "ENDED", atMs: endedAtMs(screening, presentation) },
  ];

  const next = boundaries.find((b) => b.atMs > deltaMs);
  if (!next) return null;

  return { phase: next.phase, at: new Date(screening.startsAt.getTime() + next.atMs) };
}

/** T + feature_duration_ms — where the *film itself* ends (docs/architecture.md §J: "the film becomes unavailable after the bounded grace period"). Distinct from `eventEndsAt`, which includes the post-show. */
export function featurePlaybackEndsAt(screening: Screening, presentation: Presentation): Date {
  return new Date(screening.startsAt.getTime() + presentation.featureDurationMs);
}

/** T + feature_duration_ms + postshow_duration_s×1000 — where the *room* closes. */
export function eventEndsAt(screening: Screening, presentation: Presentation): Date {
  return new Date(screening.startsAt.getTime() + endedAtMs(screening, presentation));
}

export interface PresentationValidationOptions {
  /**
   * Encoder/frame-boundary slack for the presentation-duration identity.
   * Default 100ms (~4 frames at 24fps) — enough to absorb legitimate rounding,
   * tight enough that it still catches a materially wrong presentation duration.
   * A bare `>=` was rejected in review: it would silently permit unexplained
   * playable tail content after the credits.
   */
  toleranceMs?: number;
}

/**
 * Publish-time validation (docs/domain-model.md §I). A Screening whose schedule
 * disagrees with its packaging cannot be published — this is what prevents that.
 * Returns every violation, not just the first, so an operator sees the whole
 * picture in one pass.
 */
export function validatePresentationTiming(
  screening: Screening,
  presentation: Presentation,
  options: PresentationValidationOptions = {},
): { valid: boolean; errors: string[] } {
  const toleranceMs = options.toleranceMs ?? 100;
  const errors: string[] = [];

  const expectedFeatureStartOffsetMs = screening.doorsOpenOffsetS * 1000;
  if (expectedFeatureStartOffsetMs !== presentation.featureStartOffsetMs) {
    errors.push(
      `feature_start_offset_ms (${presentation.featureStartOffsetMs}) !== doors_open_offset_s × 1000 (${expectedFeatureStartOffsetMs})`,
    );
  }

  const doorsSegmentDurationMs =
    presentation.featureStartOffsetMs - presentation.houseClosingDurationMs - presentation.preshowDurationMs;
  if (doorsSegmentDurationMs < 0) {
    errors.push(
      `countdown + pre-show (${presentation.houseClosingDurationMs + presentation.preshowDurationMs}ms) exceeds the doors-to-feature window (${presentation.featureStartOffsetMs}ms)`,
    );
  }

  const expectedPresentationDurationMs = presentation.featureStartOffsetMs + presentation.featureDurationMs;
  if (Math.abs(presentation.presentationDurationMs - expectedPresentationDurationMs) > toleranceMs) {
    errors.push(
      `presentation_duration_ms (${presentation.presentationDurationMs}) is not within ${toleranceMs}ms of feature_start_offset_ms + feature_duration_ms (${expectedPresentationDurationMs})`,
    );
  }

  if (!(presentation.creditsStartFromFeatureMs > 0 && presentation.creditsStartFromFeatureMs < presentation.featureDurationMs)) {
    errors.push(
      `credits_start_from_feature_ms (${presentation.creditsStartFromFeatureMs}) must be > 0 and < feature_duration_ms (${presentation.featureDurationMs})`,
    );
  }

  if (screening.salesCloseOffsetS !== null && screening.admissionCloseOffsetS !== null) {
    if (screening.salesCloseOffsetS * 1000 > screening.admissionCloseOffsetS * 1000) {
      errors.push("sales_close_offset_s must be <= admission_close_offset_s when both are set");
    }
  }

  if (screening.admissionCloseOffsetS !== null) {
    if (screening.admissionCloseOffsetS * 1000 > presentation.featureDurationMs) {
      errors.push("admission_close_offset_s × 1000 must be <= feature_duration_ms — never admit past the film");
    }
  }

  if (presentation.status !== "ready") {
    errors.push(`presentation.status must be 'ready', got '${presentation.status}'`);
  }

  if (!presentation.hasCaptions && presentation.captionWaiverId === null) {
    errors.push("captions must be present, or a caption_waiver_id recorded");
  }

  return { valid: errors.length === 0, errors };
}
