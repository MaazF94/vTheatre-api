/**
 * The client-side half of the server-authoritative clock (docs/architecture.md
 * §D.5). Pure NTP-style offset math — no `Date.now()`, no `performance.now()`,
 * no globals. Callers supply every timestamp; this keeps the whole module
 * deterministically testable and keeps the browser-only bits (actually reading
 * `performance.now()`/`performance.timeOrigin`, scheduling resamples) firmly
 * outside `packages/domain`.
 *
 * The critical property this buys: once a sample is taken, `serverNow()` only
 * ever advances on the caller-supplied monotonic value. A later change to the
 * system clock cannot move it — which is the whole point, since the first draft
 * of this design anchored to `Date.now()` and a clock change broke it silently.
 */

/** One round trip to `GET /v1/time`, in epoch milliseconds throughout. */
export interface RawTimingSample {
  /** Client send instant, as epoch ms (e.g. performance.timeOrigin + performance.now() at send). */
  t0: number;
  /** serverReceivedAtEpochMs — stamped as early as possible in the handler. */
  t1: number;
  /** serverSentAtEpochMs — stamped as late as possible in the handler. */
  t2: number;
  /** Client receive instant, as epoch ms. */
  t3: number;
  /** The client's raw monotonic reading (performance.now(), NOT epoch-adjusted) at t3. Used only to anchor future serverNow() calls. */
  monoAtReceipt: number;
}

/** The reduced, usable form of a sample: an epoch anchor plus the monotonic reading it was taken at. */
export interface ClockSample {
  /** Server epoch time at the moment of receipt (t3 + offset). */
  serverEpochAtReceipt: number;
  /** performance.now() at the same instant — the monotonic anchor. */
  monoAtReceipt: number;
  /** Round-trip transit time, server processing excluded. Used for outlier rejection, never for the offset itself. */
  rttMs: number;
  /** For diagnostics/testing only — not used by serverNow(). */
  offsetMs: number;
}

/**
 * The standard four-timestamp NTP calculation. `(t2 - t1)` is genuine server
 * processing time and is excluded from the RTT by construction, so a slow
 * handler never pollutes the estimate. This removes bias when the forward and
 * return network legs are roughly symmetric — it *cannot* detect asymmetry (a
 * 200ms-out/50ms-back path is off by ~75ms and no amount of sampling reveals
 * it from a single vantage point); see `selectBestSample` for how that bounded
 * error is minimized rather than hidden.
 */
export function computeClockSample(raw: RawTimingSample): ClockSample {
  const rttMs = raw.t3 - raw.t0 - (raw.t2 - raw.t1);
  const offsetMs = (raw.t1 - raw.t0 + (raw.t2 - raw.t3)) / 2;

  return {
    serverEpochAtReceipt: raw.t3 + offsetMs,
    monoAtReceipt: raw.monoAtReceipt,
    rttMs,
    offsetMs,
  };
}

/** A sample whose RTT is worse than this is noise, not signal — discard rather than let it skew a median. */
export const MAX_ACCEPTABLE_RTT_MS = 2000;

export function shouldDiscardSample(sample: ClockSample): boolean {
  return sample.rttMs > MAX_ACCEPTABLE_RTT_MS;
}

/**
 * Reduce several samples to one. Two documented, sometimes-competing goals: keep
 * the *lowest-RTT* sample's timing (asymmetry error is bounded by RTT, so a
 * tight round trip is the most trustworthy anchor) while taking the *median
 * offset* of the better half (robust against one flaky sample without letting a
 * single outlier decide the estimate).
 *
 * Policy: sort by RTT ascending, keep the best (lowest-RTT) half — rounding up
 * so a single sample still works — take the median offset of that subset, and
 * anchor the result to the lowest-RTT sample's monotonic reading.
 */
export function selectBestSample(samples: readonly ClockSample[]): ClockSample {
  if (samples.length === 0) {
    throw new Error("selectBestSample: at least one sample is required");
  }

  const acceptable = samples.filter((s) => !shouldDiscardSample(s));
  const pool = acceptable.length > 0 ? acceptable : samples;

  const byRtt = [...pool].sort((a, b) => a.rttMs - b.rttMs);
  const keepCount = Math.ceil(byRtt.length / 2);
  const best = byRtt.slice(0, keepCount);

  const offsets = [...best.map((s) => s.offsetMs)].sort((a, b) => a - b);
  const mid = Math.floor(offsets.length / 2);
  const medianOffsetMs = offsets.length % 2 === 0 ? (offsets[mid - 1]! + offsets[mid]!) / 2 : offsets[mid]!;

  const anchor = byRtt[0]!;
  // Reconstruct the anchor's own client wall-clock reading at receipt (t3): it was
  // computed as serverEpochAtReceipt = t3 + offset, so t3 = serverEpochAtReceipt - offset.
  // Re-deriving it explicitly, rather than algebraically cancelling terms below, keeps
  // this checkable by inspection instead of by trusting arithmetic that happens to work.
  const anchorT3 = anchor.serverEpochAtReceipt - anchor.offsetMs;

  return {
    // The anchor's own wall-clock reading, corrected by the more robust median offset —
    // still tied to the anchor's monoAtReceipt, so the monotonic guarantee is unaffected.
    serverEpochAtReceipt: anchorT3 + medianOffsetMs,
    monoAtReceipt: anchor.monoAtReceipt,
    rttMs: anchor.rttMs,
    offsetMs: medianOffsetMs,
  };
}

/**
 * The client's estimate of server time right now. `currentMonoMs` is the
 * caller's current raw monotonic reading (performance.now()) — advancing this
 * is the *only* thing that moves the result. A wall-clock change between the
 * sample and this call has no effect whatsoever, which is the entire guarantee
 * this module exists to provide.
 */
export function serverNow(sample: ClockSample, currentMonoMs: number): number {
  return sample.serverEpochAtReceipt + (currentMonoMs - sample.monoAtReceipt);
}

/**
 * Detects the sleep/wake-and-clock-change signal: if wall-clock time and
 * monotonic time have diverged by more than `toleranceMs` since a reference
 * point, something discontinuous happened (system clock changed, laptop slept)
 * and a resample is warranted. Pure — the caller supplies both deltas.
 */
export function detectClockDiscontinuity(wallDeltaMs: number, monoDeltaMs: number, toleranceMs = 1000): boolean {
  return Math.abs(wallDeltaMs - monoDeltaMs) > toleranceMs;
}
