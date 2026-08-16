import type { OperationalState, Presentation, Screening } from "../src/types.js";

/**
 * A representative screening/presentation pair, matching the numbers used
 * throughout docs/domain-model.md and docs/architecture.md:
 *   - doors open 30 minutes before the feature
 *   - a 10-minute countdown, a 5-minute pre-show
 *   - a 2h5m feature, credits starting 5 minutes before the end
 *   - a 30-minute post-show
 */
export function makeScreening(overrides: Partial<Screening> = {}): Screening {
  return {
    startsAt: new Date("2026-10-10T20:00:00.000Z"),
    status: "published",
    doorsOpenOffsetS: 30 * 60,
    postshowDurationS: 30 * 60,
    salesCloseOffsetS: 20 * 60,
    admissionCloseOffsetS: null,
    ...overrides,
  };
}

export function makePresentation(overrides: Partial<Presentation> = {}): Presentation {
  const houseClosingDurationMs = 10 * 60 * 1000;
  const preshowDurationMs = 5 * 60 * 1000;
  const featureStartOffsetMs = 30 * 60 * 1000; // === doorsOpenOffsetS × 1000
  const featureDurationMs = 125 * 60 * 1000; // 2h5m
  const doorsSegmentDurationMs = featureStartOffsetMs - houseClosingDurationMs - preshowDurationMs;

  return {
    doorsSegmentDurationMs,
    houseClosingDurationMs,
    preshowDurationMs,
    featureStartOffsetMs,
    featureDurationMs,
    creditsStartFromFeatureMs: featureDurationMs - 5 * 60 * 1000,
    presentationDurationMs: featureStartOffsetMs + featureDurationMs,
    status: "ready",
    hasCaptions: true,
    captionWaiverId: null,
    ...overrides,
  };
}

export function makeOperationalState(overrides: Partial<OperationalState> = {}): OperationalState {
  return {
    derivedHealth: "HEALTHY",
    operatorOverride: null,
    ...overrides,
  };
}

/** now = T + offsetMs, i.e. relative to the screening's feature start. */
export function atFeatureOffset(screening: Screening, offsetMs: number): Date {
  return new Date(screening.startsAt.getTime() + offsetMs);
}
