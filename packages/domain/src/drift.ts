/**
 * Playback drift correction (docs/architecture.md §D.5, layer 3). Each heartbeat
 * compares the player's actual position to the authoritative one; this function
 * decides what to do about the difference.
 *
 * `drift = playerPositionMs - authoritativePositionMs` — positive means the
 * player is *ahead*. Branches are evaluated top to bottom deliberately: the
 * tamper case must be checked before the generic large-drift case, or a
 * far-ahead player would be silently caught by the "hard seek" branch instead
 * of being flagged. Ahead and behind are asymmetric by design — only being far
 * *ahead* is treated as tamper, since a legitimate rebuffer or stall can only
 * put you behind, never ahead of a server-computed position.
 */

export type DriftAction =
  | { kind: "none"; driftMs: number }
  | { kind: "nudge"; driftMs: number; playbackRate: number }
  | { kind: "seek"; driftMs: number }
  | { kind: "terminate"; driftMs: number; reason: "tamper" };

const TAMPER_THRESHOLD_MS = 30_000;
const HARD_SEEK_THRESHOLD_MS = 2_000;
const NUDGE_THRESHOLD_MS = 500;
const NUDGE_RATE_AHEAD = 0.97;
const NUDGE_RATE_BEHIND = 1.03;

export function decideDriftAction(playerPositionMs: number, authoritativePositionMs: number): DriftAction {
  const driftMs = playerPositionMs - authoritativePositionMs;

  // Evaluated first: only being far *ahead* is tamper. Being far behind is a
  // legitimate (if severe) stall and falls through to a hard seek instead.
  if (driftMs > TAMPER_THRESHOLD_MS) {
    return { kind: "terminate", driftMs, reason: "tamper" };
  }

  const absDriftMs = Math.abs(driftMs);

  if (absDriftMs > HARD_SEEK_THRESHOLD_MS) {
    return { kind: "seek", driftMs };
  }

  if (absDriftMs > NUDGE_THRESHOLD_MS) {
    return { kind: "nudge", driftMs, playbackRate: driftMs > 0 ? NUDGE_RATE_AHEAD : NUDGE_RATE_BEHIND };
  }

  return { kind: "none", driftMs };
}
