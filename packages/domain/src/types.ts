/**
 * Domain types. Field names mirror docs/data-and-api.md so that a caller can pass
 * database rows straight through — this package never constructs its own.
 */

export type ScreeningStatus = "draft" | "published" | "canceled";

/**
 * A Screening's schedule. `startsAt` is T — the single absolute UTC instant the
 * feature begins (docs/product-spec.md "Showtime"). Everything else is an offset
 * from it.
 */
export interface Screening {
  /** T — the feature's start instant. Absolute, timezone-free. */
  startsAt: Date;
  status: ScreeningStatus;
  /** Doors open this many seconds before T. Authoring convenience — see doorsOpenOffsetMs. */
  doorsOpenOffsetS: number;
  /** The room stays open this many seconds after the feature ends. */
  postshowDurationS: number;
  /** After T + this many seconds, the screening can no longer be bought. Unset = never closes early. */
  salesCloseOffsetS: number | null;
  /** After T + this many seconds, an existing ticket can no longer be used to enter. Unset = admit until feature end. */
  admissionCloseOffsetS: number | null;
}

export type PresentationStatus = "packaging" | "ready" | "failed";

/**
 * The immutable, per-Screening packaged timeline (docs/architecture.md §D.4).
 * All durations are milliseconds — see the "every domain computation is in
 * milliseconds" rule in docs/domain-model.md §I.
 */
export interface Presentation {
  /** Position 0 of the presentation is doors open; this is the house-ambience segment length. */
  doorsSegmentDurationMs: number;
  houseClosingDurationMs: number;
  preshowDurationMs: number;
  /**
   * The defining identity: feature_start_offset_ms === doors_open_offset_s × 1000.
   * Carried as its own field (rather than derived) because it is what the
   * publish-time validator checks the schedule against.
   */
  featureStartOffsetMs: number;
  featureDurationMs: number;
  /** Feature-relative. Required in MVP — see docs/domain-model.md §I. */
  creditsStartFromFeatureMs: number;
  presentationDurationMs: number;
  status: PresentationStatus;
  hasCaptions: boolean;
  captionWaiverId: string | null;
}

/**
 * The full screening timeline. Phases are derived purely from `now` against this —
 * never stored, never written.
 */
export type Phase =
  | "DRAFT"
  | "SCHEDULED"
  | "DOORS_OPEN"
  | "HOUSE_CLOSING"
  | "PRESHOW"
  | "FEATURE"
  | "CREDITS"
  | "POSTSHOW"
  | "ENDED"
  | "CANCELED";

/** Phases during which a playback grant is issuable at all (before capability/health gating). */
export const GRANT_ISSUABLE_PHASES: ReadonlySet<Phase> = new Set([
  "DOORS_OPEN",
  "HOUSE_CLOSING",
  "PRESHOW",
  "FEATURE",
  "CREDITS",
]);

/** Phases during which an attendee may check in. */
export const CHECK_IN_ADMISSIBLE_PHASES: ReadonlySet<Phase> = GRANT_ISSUABLE_PHASES;

/** System-derived health, from heartbeat telemetry. Never operator-set. */
export type DerivedHealth = "HEALTHY" | "DEGRADED";

/** Operator-only override, always with a logged reason. Never automatic. */
export type OperatorOverride = "CURTAIN_HELD" | "ABORTED" | null;

/** The union of values `effectiveOperationalStatus` can resolve to. */
export type OperationalStatus = DerivedHealth | "CURTAIN_HELD" | "ABORTED";

/**
 * Two columns, two writers (docs/domain-model.md §I.2). `derivedHealth` is
 * system-computed from telemetry; `operatorOverride` is set only by an operator
 * action, and — when present — always wins.
 */
export interface OperationalState {
  derivedHealth: DerivedHealth;
  operatorOverride: OperatorOverride;
}

export type TicketStatus = "issued" | "admitted" | "used" | "revoked" | "void";

export interface Ticket {
  status: TicketStatus;
}

export interface PlaybackSession {
  /** Non-null once the session has ended (completed, superseded, timeout, revoked, tamper). */
  endedAt: Date | null;
}
