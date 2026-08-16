import { describe, expect, it } from "vitest";
import {
  derivePhase,
  eventEndsAt,
  featurePlaybackEndsAt,
  nextTransition,
  presentationPositionMs,
  validatePresentationTiming,
} from "../src/screening-clock.js";
import type { Phase } from "../src/types.js";
import { atFeatureOffset, makePresentation, makeScreening } from "./fixtures.js";

// Fixture boundaries, in ms relative to T (see fixtures.ts):
//   DOORS_OPEN    -1_800_000  (T - 30min)
//   HOUSE_CLOSING   -900_000  (T - 15min)
//   PRESHOW         -300_000  (T -  5min)
//   FEATURE               0   (T + 0)
//   CREDITS       7_200_000   (T + 120min)
//   POSTSHOW      7_500_000   (T + 125min = feature end)
//   ENDED         9_300_000   (T + 155min)

describe("derivePhase", () => {
  const screening = makeScreening();
  const presentation = makePresentation();

  it.each<[string, number, Phase]>([
    ["deep in SCHEDULED", -1_000 * 60 * 60 * 24, "SCHEDULED"],
    ["1ms before DOORS_OPEN boundary", -1_800_001, "SCHEDULED"],
    ["exactly at DOORS_OPEN boundary (T-30min)", -1_800_000, "DOORS_OPEN"],
    ["interior DOORS_OPEN", -1_000_000, "DOORS_OPEN"],
    ["1ms before HOUSE_CLOSING boundary", -900_001, "DOORS_OPEN"],
    ["exactly at HOUSE_CLOSING boundary (T-15min)", -900_000, "HOUSE_CLOSING"],
    ["interior HOUSE_CLOSING", -600_000, "HOUSE_CLOSING"],
    ["1ms before PRESHOW boundary", -300_001, "HOUSE_CLOSING"],
    ["exactly at PRESHOW boundary (T-5min)", -300_000, "PRESHOW"],
    ["interior PRESHOW", -150_000, "PRESHOW"],
    ["1ms before FEATURE boundary", -1, "PRESHOW"],
    ["exactly at FEATURE boundary (T+0) — a timeline offset, not a switch", 0, "FEATURE"],
    ["late entry at +1s", 1_000, "FEATURE"],
    ["late entry at +14m — the analytic that proves the mechanic", 14 * 60 * 1000, "FEATURE"],
    ["late entry at +119m, still before credits", 119 * 60 * 1000, "FEATURE"],
    ["1ms before CREDITS boundary", 7_199_999, "FEATURE"],
    ["exactly at CREDITS boundary (T+120min)", 7_200_000, "CREDITS"],
    ["interior CREDITS", 7_350_000, "CREDITS"],
    ["1ms before POSTSHOW boundary", 7_499_999, "CREDITS"],
    ["exactly at POSTSHOW boundary (feature end, T+125min)", 7_500_000, "POSTSHOW"],
    ["interior POSTSHOW", 8_000_000, "POSTSHOW"],
    ["1ms before ENDED boundary", 9_299_999, "POSTSHOW"],
    ["exactly at ENDED boundary (T+155min)", 9_300_000, "ENDED"],
    ["well past ENDED", 20_000_000, "ENDED"],
  ])("%s → %s", (_label, offsetMs, expected) => {
    expect(derivePhase(screening, presentation, atFeatureOffset(screening, offsetMs))).toBe(expected);
  });

  it("returns DRAFT regardless of time when screening.status is 'draft'", () => {
    const draft = makeScreening({ status: "draft" });
    expect(derivePhase(draft, presentation, atFeatureOffset(draft, 0))).toBe("DRAFT");
    expect(derivePhase(draft, presentation, atFeatureOffset(draft, 999_999_999))).toBe("DRAFT");
  });

  it("returns CANCELED regardless of time when screening.status is 'canceled', even mid-feature", () => {
    const canceled = makeScreening({ status: "canceled" });
    expect(derivePhase(canceled, presentation, atFeatureOffset(canceled, 3_000_000))).toBe("CANCELED");
  });

  it("is unaffected by a DST transition in any local timezone — all math is absolute UTC", () => {
    // 2026-11-01 is the US fall-back DST transition (America/New_York).
    // A screening starting right at the ambiguous local hour must still derive
    // phases from plain UTC epoch arithmetic, with no local-time involvement at all.
    const dstScreening = makeScreening({ startsAt: new Date("2026-11-01T06:00:00.000Z") });
    expect(derivePhase(dstScreening, presentation, atFeatureOffset(dstScreening, -1_800_000))).toBe("DOORS_OPEN");
    expect(derivePhase(dstScreening, presentation, atFeatureOffset(dstScreening, 0))).toBe("FEATURE");
    expect(derivePhase(dstScreening, presentation, atFeatureOffset(dstScreening, 7_200_000))).toBe("CREDITS");
    expect(derivePhase(dstScreening, presentation, atFeatureOffset(dstScreening, 9_300_000))).toBe("ENDED");
  });

  it("handles a feature that spans a midnight-UTC crossing", () => {
    // Starts 10 minutes before midnight UTC — FEATURE, CREDITS, POSTSHOW and ENDED
    // all fall on the following calendar day in UTC.
    const midnightScreening = makeScreening({ startsAt: new Date("2026-10-10T23:50:00.000Z") });
    expect(derivePhase(midnightScreening, presentation, new Date("2026-10-10T23:50:00.000Z"))).toBe("FEATURE");
    expect(derivePhase(midnightScreening, presentation, new Date("2026-10-11T00:00:00.000Z"))).toBe("FEATURE");
    expect(derivePhase(midnightScreening, presentation, atFeatureOffset(midnightScreening, 7_200_000))).toBe(
      "CREDITS",
    );
    expect(new Date(midnightScreening.startsAt.getTime() + 7_200_000).getUTCDate()).toBe(11);
    expect(derivePhase(midnightScreening, presentation, atFeatureOffset(midnightScreening, 9_300_000))).toBe("ENDED");
  });
});

describe("presentationPositionMs", () => {
  const screening = makeScreening();
  const presentation = makePresentation();

  it("is 0 at doors open (position 0 of the presentation IS doors open)", () => {
    expect(presentationPositionMs(screening, presentation, atFeatureOffset(screening, -1_800_000))).toBe(0);
  });

  it("equals feature_start_offset_ms exactly at T+0", () => {
    expect(presentationPositionMs(screening, presentation, atFeatureOffset(screening, 0))).toBe(1_800_000);
  });

  it("late entry at +14m lands at feature_start_offset_ms + 840_000ms — the mechanic itself", () => {
    const positionMs = presentationPositionMs(screening, presentation, atFeatureOffset(screening, 14 * 60 * 1000));
    expect(positionMs).toBe(1_800_000 + 840_000);
  });

  it("clamps to 0 before doors open, never negative", () => {
    expect(presentationPositionMs(screening, presentation, atFeatureOffset(screening, -3_000_000))).toBe(0);
  });

  it("clamps to presentation_duration_ms after the presentation's own end", () => {
    // At the ENDED boundary the raw formula would exceed presentation_duration_ms
    // (which does not include the post-show) — must clamp, not overshoot.
    const positionMs = presentationPositionMs(screening, presentation, atFeatureOffset(screening, 9_300_000));
    expect(positionMs).toBe(presentation.presentationDurationMs);
  });
});

describe("nextTransition", () => {
  const presentation = makePresentation();

  it("is null for a draft screening — no automatic transition until published", () => {
    const draft = makeScreening({ status: "draft" });
    expect(nextTransition(draft, presentation, atFeatureOffset(draft, 0))).toBeNull();
  });

  it("is null for a canceled screening — terminal", () => {
    const canceled = makeScreening({ status: "canceled" });
    expect(nextTransition(canceled, presentation, atFeatureOffset(canceled, 0))).toBeNull();
  });

  it("predicts DOORS_OPEN from deep in SCHEDULED", () => {
    const screening = makeScreening();
    const next = nextTransition(screening, presentation, atFeatureOffset(screening, -10_000_000));
    expect(next).toEqual({ phase: "DOORS_OPEN", at: atFeatureOffset(screening, -1_800_000) });
  });

  it("predicts ENDED from interior POSTSHOW — the final transition", () => {
    const screening = makeScreening();
    const next = nextTransition(screening, presentation, atFeatureOffset(screening, 8_000_000));
    expect(next).toEqual({ phase: "ENDED", at: atFeatureOffset(screening, 9_300_000) });
  });

  it("is null once ENDED — no further transition", () => {
    const screening = makeScreening();
    expect(nextTransition(screening, presentation, atFeatureOffset(screening, 9_300_000))).toBeNull();
    expect(nextTransition(screening, presentation, atFeatureOffset(screening, 50_000_000))).toBeNull();
  });

  it("skips a boundary exactly as it occurs — predicts the boundary AFTER the one just reached", () => {
    // At the exact DOORS_OPEN instant, derivePhase says we're already in DOORS_OPEN;
    // nextTransition must not predict DOORS_OPEN again.
    const screening = makeScreening();
    const now = atFeatureOffset(screening, -1_800_000);
    expect(derivePhase(screening, presentation, now)).toBe("DOORS_OPEN");
    expect(nextTransition(screening, presentation, now)).toEqual({
      phase: "HOUSE_CLOSING",
      at: atFeatureOffset(screening, -900_000),
    });
  });
});

describe("featurePlaybackEndsAt / eventEndsAt", () => {
  it("featurePlaybackEndsAt is T + feature_duration_ms — the film, not the room", () => {
    const screening = makeScreening();
    const presentation = makePresentation();
    expect(featurePlaybackEndsAt(screening, presentation)).toEqual(atFeatureOffset(screening, 7_500_000));
  });

  it("eventEndsAt includes the post-show — the room, not the film", () => {
    const screening = makeScreening();
    const presentation = makePresentation();
    expect(eventEndsAt(screening, presentation)).toEqual(atFeatureOffset(screening, 9_300_000));
    expect(eventEndsAt(screening, presentation).getTime()).toBeGreaterThan(
      featurePlaybackEndsAt(screening, presentation).getTime(),
    );
  });
});

describe("validatePresentationTiming — publish-time gate", () => {
  it("accepts a well-formed screening/presentation pair", () => {
    const result = validatePresentationTiming(makeScreening(), makePresentation());
    expect(result).toEqual({ valid: true, errors: [] });
  });

  it("rejects when feature_start_offset_ms !== doors_open_offset_s × 1000", () => {
    const presentation = makePresentation({ featureStartOffsetMs: 1_900_000 });
    const result = validatePresentationTiming(makeScreening(), presentation);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("feature_start_offset_ms"))).toBe(true);
  });

  it("rejects when the countdown + pre-show exceed the doors window", () => {
    // houseClosing(600_000) + preshow(600_000) = 1_200_000 > featureStartOffsetMs would need
    // to exceed 1_800_000 to trigger — push preshow up so the sum overflows the doors window.
    const presentation = makePresentation({ preshowDurationMs: 1_300_000 });
    const result = validatePresentationTiming(makeScreening(), presentation);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("doors-to-feature window"))).toBe(true);
  });

  it("rejects a presentation_duration_ms that overshoots tolerance", () => {
    const presentation = makePresentation({ presentationDurationMs: 9_300_000 + 500 });
    const result = validatePresentationTiming(makeScreening(), presentation, { toleranceMs: 100 });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("presentation_duration_ms"))).toBe(true);
  });

  it("accepts a presentation_duration_ms within the configured tolerance", () => {
    const presentation = makePresentation({ presentationDurationMs: 9_300_000 + 50 });
    const result = validatePresentationTiming(makeScreening(), presentation, { toleranceMs: 100 });
    expect(result.valid).toBe(true);
  });

  it("rejects credits_start_from_feature_ms <= 0", () => {
    const presentation = makePresentation({ creditsStartFromFeatureMs: 0 });
    const result = validatePresentationTiming(makeScreening(), presentation);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("credits_start_from_feature_ms"))).toBe(true);
  });

  it("rejects credits_start_from_feature_ms >= feature_duration_ms", () => {
    const presentation = makePresentation({ creditsStartFromFeatureMs: 7_500_000 });
    const result = validatePresentationTiming(makeScreening(), presentation);
    expect(result.valid).toBe(false);
  });

  it("rejects sales_close_offset_s > admission_close_offset_s when both are set", () => {
    const screening = makeScreening({ salesCloseOffsetS: 1200, admissionCloseOffsetS: 600 });
    const result = validatePresentationTiming(screening, makePresentation());
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("sales_close_offset_s"))).toBe(true);
  });

  it("rejects admission_close_offset_s × 1000 > feature_duration_ms", () => {
    const screening = makeScreening({ admissionCloseOffsetS: 8000 });
    const result = validatePresentationTiming(screening, makePresentation());
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("admission_close_offset_s"))).toBe(true);
  });

  it("rejects a presentation whose status is not 'ready'", () => {
    const presentation = makePresentation({ status: "packaging" });
    const result = validatePresentationTiming(makeScreening(), presentation);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("status"))).toBe(true);
  });

  it("rejects missing captions with no waiver, accepts a waiver, accepts captions", () => {
    const noCaptionsNoWaiver = makePresentation({ hasCaptions: false, captionWaiverId: null });
    expect(validatePresentationTiming(makeScreening(), noCaptionsNoWaiver).valid).toBe(false);

    const waived = makePresentation({ hasCaptions: false, captionWaiverId: "waiver-1" });
    expect(validatePresentationTiming(makeScreening(), waived).valid).toBe(true);

    const captioned = makePresentation({ hasCaptions: true, captionWaiverId: null });
    expect(validatePresentationTiming(makeScreening(), captioned).valid).toBe(true);
  });

  it("reports every violation in one pass, not just the first", () => {
    const screening = makeScreening({ admissionCloseOffsetS: 8000 });
    const presentation = makePresentation({ creditsStartFromFeatureMs: 0, status: "packaging" });
    const result = validatePresentationTiming(screening, presentation);
    expect(result.errors.length).toBeGreaterThanOrEqual(3);
  });
});
