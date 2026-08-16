/**
 * The four canonical authorization policies (docs/domain-model.md §I.1b).
 *
 * "Revision 6 wrote check-in as 'requires phase >= DOORS_OPEN'. Phases are an
 * ordered list, so that expression also admits POSTSHOW and ENDED — anyone could
 * check in to a screening that finished an hour ago." Every decision here is
 * **membership in an explicit set, never an ordinal comparison** — these are the
 * security-critical surface of the whole product, called identically by the API,
 * the operator console and the tests.
 */

import { derivePhase, featurePlaybackEndsAt, presentationPositionMs } from "./screening-clock.js";
import type { OperationalState, OperationalStatus, Phase, PlaybackSession, Presentation, Screening, Ticket } from "./types.js";
import { CHECK_IN_ADMISSIBLE_PHASES, GRANT_ISSUABLE_PHASES } from "./types.js";

/**
 * Resolve the two-column health model to the single status everything else
 * reads. An operator override always wins — a held or aborted screening never
 * silently reverts to HEALTHY because telemetry happened to recover
 * (docs/domain-model.md §I.2).
 */
export function effectiveOperationalStatus(state: OperationalState): OperationalStatus {
  return state.operatorOverride ?? state.derivedHealth;
}

/**
 * Pure: can this screening be bought right now? Does not touch capacity — that
 * check needs a database lock and lives in the transactional `reserveCapacity`,
 * not here (docs/domain-model.md §I.1b).
 */
export function isSalesWindowOpen(screening: Screening, operationalState: OperationalState, now: Date): boolean {
  if (screening.status !== "published") return false;
  if (effectiveOperationalStatus(operationalState) === "ABORTED") return false;

  if (screening.salesCloseOffsetS !== null) {
    const salesCloseAt = screening.startsAt.getTime() + screening.salesCloseOffsetS * 1000;
    if (now.getTime() >= salesCloseAt) return false;
  }

  return true;
}

/**
 * Can this ticket check in right now? Gated by ticket state, admissible phase,
 * the admission-close cutoff (when set), and — as a floor that holds even when
 * admission_close is unset — never past the feature's own end. A canceled or
 * aborted screening never admits.
 *
 * A curtain hold does *not* block check-in: the room can still receive guests
 * while a fault is being fixed. Only playback grants are refused during a hold
 * (see `canStartPlayback`).
 */
export function canCheckIn(screening: Screening, presentation: Presentation, ticket: Ticket, operationalState: OperationalState, now: Date): boolean {
  if (ticket.status !== "issued") return false;
  if (screening.status !== "published") return false;
  if (effectiveOperationalStatus(operationalState) === "ABORTED") return false;

  const phase = derivePhase(screening, presentation, now);
  if (!CHECK_IN_ADMISSIBLE_PHASES.has(phase)) return false;

  if (screening.admissionCloseOffsetS !== null) {
    const admissionCloseAt = screening.startsAt.getTime() + screening.admissionCloseOffsetS * 1000;
    if (now.getTime() >= admissionCloseAt) return false;
  }

  // The floor: never admit past the feature's own end, regardless of admission_close.
  // Under the current phase boundaries this is structurally unreachable as a TRUE
  // branch — CREDITS is defined to end exactly at featurePlaybackEndsAt, so the
  // phase-membership check above already excludes every `now` this would catch.
  // Kept anyway as an explicit invariant: if CHECK_IN_ADMISSIBLE_PHASES is ever
  // loosened without this line changing too, the floor still holds.
  if (now.getTime() >= featurePlaybackEndsAt(screening, presentation).getTime()) return false;

  return true;
}

/**
 * May a *new* playback session be started? Set membership only —
 * `{DOORS_OPEN..CREDITS} × {HEALTHY, DEGRADED}` — never an ordinal comparison.
 * A curtain hold and an abort both refuse new sessions; only an existing live
 * session's *renewal* is treated differently (see `canRenewLicense`).
 */
export function canStartPlayback(phase: Phase, operationalStatus: OperationalStatus): boolean {
  return GRANT_ISSUABLE_PHASES.has(phase) && (operationalStatus === "HEALTHY" || operationalStatus === "DEGRADED");
}

export interface LicenseRenewalOptions {
  /**
   * Bounded grace after featurePlaybackEndsAt during which renewal is still
   * permitted (docs/architecture.md §J: "the film remains fetchable through the
   * grace period"). Default 0 — callers that grant a grace window pass it
   * explicitly rather than relying on an implicit magic number here.
   */
  graceMs?: number;
}

/**
 * May an *already-authorized, live* session renew its licence? Deliberately more
 * permissive than `canStartPlayback` during a curtain hold — "the curtain must
 * not kill the very pipeline it exists to protect" (docs/domain-model.md §I.2):
 * a CDM renewal mid-hold is allowed so the DRM session survives to resume. An
 * abort refuses renewal immediately; existing bearer access still expires at its
 * own TTL, which is a documented upper bound, not instant revocation.
 */
export function canRenewLicense(
  session: PlaybackSession,
  screening: Screening,
  presentation: Presentation,
  operationalStatus: OperationalStatus,
  now: Date,
  options: LicenseRenewalOptions = {},
): boolean {
  if (session.endedAt !== null) return false;
  if (operationalStatus === "ABORTED") return false;

  const graceMs = options.graceMs ?? 0;
  const upperBoundMs = featurePlaybackEndsAt(screening, presentation).getTime() + graceMs;
  if (now.getTime() >= upperBoundMs) return false;

  return true;
}

/** Re-exported for convenience — callers computing a grant response need both the gate and the position. */
export { presentationPositionMs };
