import { describe, expect, it } from "vitest";
import {
  computeClockSample,
  detectClockDiscontinuity,
  MAX_ACCEPTABLE_RTT_MS,
  selectBestSample,
  serverNow,
  shouldDiscardSample,
  type ClockSample,
  type RawTimingSample,
} from "../src/clock-sync.js";

/**
 * Builds a raw four-timestamp sample from an explicit true offset (server minus
 * client wall clock) and one-way forward/backward network legs, plus server
 * processing time. This lets each test state its scenario in physical terms
 * (latency, asymmetry, processing delay) rather than pre-computed timestamps.
 */
function buildRawSample(params: {
  t0?: number;
  trueOffsetMs: number;
  forwardLatencyMs: number;
  backwardLatencyMs: number;
  serverProcessingMs?: number;
  monoAtReceipt?: number;
}): RawTimingSample {
  const t0 = params.t0 ?? 1_000_000;
  const serverProcessingMs = params.serverProcessingMs ?? 10;
  const t1 = t0 + params.trueOffsetMs + params.forwardLatencyMs;
  const t2 = t1 + serverProcessingMs;
  const t3 = t2 - params.trueOffsetMs + params.backwardLatencyMs;
  return { t0, t1, t2, t3, monoAtReceipt: params.monoAtReceipt ?? 100_000 };
}

describe("computeClockSample — NTP four-timestamp offset", () => {
  it("symmetric latency produces no systematic bias, regardless of magnitude", () => {
    for (const legMs of [10, 400, 5000]) {
      const raw = buildRawSample({ trueOffsetMs: 5000, forwardLatencyMs: legMs, backwardLatencyMs: legMs });
      const sample = computeClockSample(raw);
      expect(sample.offsetMs).toBe(5000);
    }
  });

  it("a large server processing delay is excluded from RTT and has zero effect on the offset", () => {
    const fast = computeClockSample(
      buildRawSample({ trueOffsetMs: 5000, forwardLatencyMs: 400, backwardLatencyMs: 400, serverProcessingMs: 10 }),
    );
    const slow = computeClockSample(
      buildRawSample({ trueOffsetMs: 5000, forwardLatencyMs: 400, backwardLatencyMs: 400, serverProcessingMs: 5000 }),
    );

    expect(fast.rttMs).toBe(800); // pure network transit: 400 + 400
    expect(slow.rttMs).toBe(800); // identical — the extra 5000ms processing never enters rtt
    expect(slow.offsetMs).toBe(fast.offsetMs);
    expect(slow.offsetMs).toBe(5000);
  });

  it("asymmetric latency (200ms out / 50ms back) produces a bounded, non-zero, measured error — NTP cannot detect path asymmetry", () => {
    const raw = buildRawSample({ trueOffsetMs: 5000, forwardLatencyMs: 200, backwardLatencyMs: 50 });
    const sample = computeClockSample(raw);

    // The bias is exactly (forward - backward) / 2 = 75ms — this is the number
    // docs/architecture.md §D.5 states, and it is not zero: NTP cannot see it.
    expect(sample.offsetMs).toBe(5075);
    expect(sample.offsetMs).not.toBe(5000);
    expect(Math.abs(sample.offsetMs - 5000)).toBeLessThanOrEqual(Math.abs(200 - 50));
  });

  it("a second asymmetric split (500ms out / 100ms back) confirms the bias formula generalizes", () => {
    const raw = buildRawSample({ trueOffsetMs: -2000, forwardLatencyMs: 500, backwardLatencyMs: 100 });
    const sample = computeClockSample(raw);
    expect(sample.offsetMs).toBe(-2000 + (500 - 100) / 2);
  });

  it("serverEpochAtReceipt is t3 + offset — server time at the moment of receipt", () => {
    const raw = buildRawSample({ trueOffsetMs: 5000, forwardLatencyMs: 400, backwardLatencyMs: 400 });
    const sample = computeClockSample(raw);
    expect(sample.serverEpochAtReceipt).toBe(raw.t3 + sample.offsetMs);
  });
});

describe("serverNow — the monotonic-anchor guarantee", () => {
  it("only advances on the monotonic delta; a wall-clock jump between sample and now cannot move it", () => {
    const raw = buildRawSample({ trueOffsetMs: 5000, forwardLatencyMs: 400, backwardLatencyMs: 400, monoAtReceipt: 100_000 });
    const sample = computeClockSample(raw);

    const before = serverNow(sample, 100_000);
    const tenMinutesMs = 10 * 60 * 1000;
    const after = serverNow(sample, 100_000 + tenMinutesMs);

    // The only lever serverNow exposes is the monotonic reading — there is no
    // wall-clock parameter for a system-clock change to enter through at all.
    expect(after - before).toBe(tenMinutesMs);
  });

  it("at the exact receipt instant, serverNow equals serverEpochAtReceipt", () => {
    const raw = buildRawSample({ trueOffsetMs: 5000, forwardLatencyMs: 400, backwardLatencyMs: 400, monoAtReceipt: 100_000 });
    const sample = computeClockSample(raw);
    expect(serverNow(sample, 100_000)).toBe(sample.serverEpochAtReceipt);
  });
});

describe("shouldDiscardSample", () => {
  it("keeps a sample at or under the threshold", () => {
    expect(shouldDiscardSample({ rttMs: MAX_ACCEPTABLE_RTT_MS, serverEpochAtReceipt: 0, monoAtReceipt: 0, offsetMs: 0 })).toBe(
      false,
    );
  });

  it("discards a sample over the threshold", () => {
    expect(
      shouldDiscardSample({ rttMs: MAX_ACCEPTABLE_RTT_MS + 1, serverEpochAtReceipt: 0, monoAtReceipt: 0, offsetMs: 0 }),
    ).toBe(true);
  });
});

function sample(offsetMs: number, rttMs: number, monoAtReceipt = 0): ClockSample {
  return { offsetMs, rttMs, serverEpochAtReceipt: monoAtReceipt + offsetMs, monoAtReceipt };
}

describe("selectBestSample — outlier rejection + median-of-best-half, anchored to the lowest-RTT sample", () => {
  it("returns the sole sample when only one is given", () => {
    const only = sample(5000, 300);
    expect(selectBestSample([only])).toEqual(only);
  });

  it("a single high-RTT outlier does not move the result away from the low-RTT samples' offsets", () => {
    const samples = [sample(5000, 100), sample(5010, 120), sample(9999, 1900)];
    const result = selectBestSample(samples);
    // keepCount = ceil(3/2) = 2 → the two lowest-RTT samples (100, 120) are kept;
    // the 1900ms-RTT outlier's offset (9999) must not appear in the result.
    expect(result.offsetMs).toBeCloseTo((5000 + 5010) / 2, 5);
  });

  it("discards samples over MAX_ACCEPTABLE_RTT_MS entirely when better samples exist", () => {
    const samples = [sample(5000, 50), sample(999_999, MAX_ACCEPTABLE_RTT_MS + 500)];
    const result = selectBestSample(samples);
    expect(result.offsetMs).toBe(5000);
  });

  it("falls back to using all samples if every one exceeds the RTT threshold — some estimate beats none", () => {
    const samples = [sample(5000, MAX_ACCEPTABLE_RTT_MS + 100), sample(5100, MAX_ACCEPTABLE_RTT_MS + 200)];
    const result = selectBestSample(samples);
    expect(Number.isFinite(result.offsetMs)).toBe(true);
  });

  it("anchors the result to the lowest-RTT sample's monotonic reading", () => {
    const low = sample(5000, 50, /* monoAtReceipt */ 42_000);
    const higher = sample(5010, 300, 99_000);
    const result = selectBestSample([higher, low]);
    expect(result.monoAtReceipt).toBe(42_000);
    expect(result.rttMs).toBe(50);
  });

  it("computes an even-count median as the average of the two middle offsets", () => {
    const samples = [sample(1000, 10), sample(2000, 20), sample(3000, 30), sample(4000, 40)];
    // keepCount = ceil(4/2) = 2 → keeps the two lowest-RTT (1000, 2000) → median = 1500
    const result = selectBestSample(samples);
    expect(result.offsetMs).toBe(1500);
  });

  it("throws on an empty sample set — resampling is the caller's job, not silent fabrication", () => {
    expect(() => selectBestSample([])).toThrow();
  });
});

describe("detectClockDiscontinuity", () => {
  it("is false when wall and monotonic deltas agree within tolerance", () => {
    expect(detectClockDiscontinuity(5000, 5000)).toBe(false);
    expect(detectClockDiscontinuity(5000, 5500, 1000)).toBe(false);
  });

  it("is true when wall and monotonic deltas diverge beyond tolerance — the sleep/wake or clock-change signal", () => {
    expect(detectClockDiscontinuity(5000, 6500, 1000)).toBe(true);
  });

  it("respects a custom tolerance", () => {
    expect(detectClockDiscontinuity(5000, 5300, 200)).toBe(true);
    expect(detectClockDiscontinuity(5000, 5300, 500)).toBe(false);
  });
});
