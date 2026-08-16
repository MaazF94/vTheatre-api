import { describe, expect, it } from "vitest";
import {
  canCheckIn,
  canRenewLicense,
  canStartPlayback,
  effectiveOperationalStatus,
  isSalesWindowOpen,
} from "../src/policies.js";
import type { OperationalStatus, Phase, PlaybackSession, Ticket } from "../src/types.js";
import { atFeatureOffset, makeOperationalState, makePresentation, makeScreening } from "./fixtures.js";

describe("effectiveOperationalStatus", () => {
  it("returns derivedHealth when there is no operator override", () => {
    expect(effectiveOperationalStatus({ derivedHealth: "HEALTHY", operatorOverride: null })).toBe("HEALTHY");
    expect(effectiveOperationalStatus({ derivedHealth: "DEGRADED", operatorOverride: null })).toBe("DEGRADED");
  });

  it("an operator override always wins over derivedHealth", () => {
    expect(effectiveOperationalStatus({ derivedHealth: "HEALTHY", operatorOverride: "CURTAIN_HELD" })).toBe(
      "CURTAIN_HELD",
    );
    expect(effectiveOperationalStatus({ derivedHealth: "DEGRADED", operatorOverride: "ABORTED" })).toBe("ABORTED");
    // A held/aborted screening does not silently revert to HEALTHY because telemetry recovered.
    expect(effectiveOperationalStatus({ derivedHealth: "HEALTHY", operatorOverride: "ABORTED" })).toBe("ABORTED");
  });
});

describe("isSalesWindowOpen", () => {
  it("is open for a published screening before sales close, healthy", () => {
    const screening = makeScreening();
    expect(isSalesWindowOpen(screening, makeOperationalState(), atFeatureOffset(screening, -2_000_000))).toBe(true);
  });

  it("closes at sales_close_offset_s (T + 20min in the fixture)", () => {
    const screening = makeScreening({ salesCloseOffsetS: 1200 });
    expect(isSalesWindowOpen(screening, makeOperationalState(), atFeatureOffset(screening, 1_199_999))).toBe(true);
    expect(isSalesWindowOpen(screening, makeOperationalState(), atFeatureOffset(screening, 1_200_000))).toBe(false);
  });

  it("stays open indefinitely when sales_close_offset_s is unset", () => {
    const screening = makeScreening({ salesCloseOffsetS: null });
    expect(isSalesWindowOpen(screening, makeOperationalState(), atFeatureOffset(screening, 999_999_999))).toBe(true);
  });

  it("is never open for draft or canceled screenings", () => {
    const draft = makeScreening({ status: "draft" });
    const canceled = makeScreening({ status: "canceled" });
    expect(isSalesWindowOpen(draft, makeOperationalState(), atFeatureOffset(draft, -2_000_000))).toBe(false);
    expect(isSalesWindowOpen(canceled, makeOperationalState(), atFeatureOffset(canceled, -2_000_000))).toBe(false);
  });

  it("closes immediately on ABORTED, regardless of sales_close_offset_s", () => {
    const screening = makeScreening({ salesCloseOffsetS: null });
    const aborted = makeOperationalState({ operatorOverride: "ABORTED" });
    expect(isSalesWindowOpen(screening, aborted, atFeatureOffset(screening, -2_000_000))).toBe(false);
  });

  it("stays open under CURTAIN_HELD — only ABORTED closes sales", () => {
    const screening = makeScreening();
    const held = makeOperationalState({ operatorOverride: "CURTAIN_HELD" });
    expect(isSalesWindowOpen(screening, held, atFeatureOffset(screening, -2_000_000))).toBe(true);
  });
});

describe("canCheckIn", () => {
  const presentation = makePresentation();
  const issued: Ticket = { status: "issued" };

  it("allows check-in during any admissible phase (doors open through credits) for an issued ticket", () => {
    const screening = makeScreening();
    for (const offsetMs of [-1_800_000, -900_000, -300_000, 0, 7_000_000]) {
      expect(canCheckIn(screening, presentation, issued, makeOperationalState(), atFeatureOffset(screening, offsetMs))).toBe(
        true,
      );
    }
  });

  it("refuses check-in before doors open — this is the ordinal-comparison bug the policy exists to prevent", () => {
    const screening = makeScreening();
    expect(
      canCheckIn(screening, presentation, issued, makeOperationalState(), atFeatureOffset(screening, -1_800_001)),
    ).toBe(false);
  });

  it("refuses check-in in POSTSHOW or ENDED — a phase >= DOORS_OPEN comparison would have wrongly allowed this", () => {
    const screening = makeScreening();
    expect(canCheckIn(screening, presentation, issued, makeOperationalState(), atFeatureOffset(screening, 7_600_000))).toBe(
      false,
    ); // POSTSHOW
    expect(canCheckIn(screening, presentation, issued, makeOperationalState(), atFeatureOffset(screening, 9_400_000))).toBe(
      false,
    ); // ENDED
  });

  it("refuses check-in for a ticket that is not 'issued' (already admitted, used, revoked, void)", () => {
    const screening = makeScreening();
    const now = atFeatureOffset(screening, 0);
    for (const status of ["admitted", "used", "revoked", "void"] as const) {
      expect(canCheckIn(screening, presentation, { status }, makeOperationalState(), now)).toBe(false);
    }
  });

  it("respects admission_close_offset_s when set", () => {
    const screening = makeScreening({ admissionCloseOffsetS: 1200 }); // T+20min
    expect(canCheckIn(screening, presentation, issued, makeOperationalState(), atFeatureOffset(screening, 1_199_999))).toBe(
      true,
    );
    expect(canCheckIn(screening, presentation, issued, makeOperationalState(), atFeatureOffset(screening, 1_200_000))).toBe(
      false,
    );
  });

  it("never admits past the feature's own end, even when admission_close_offset_s is unset", () => {
    const screening = makeScreening({ admissionCloseOffsetS: null });
    // 7_500_000 is featurePlaybackEndsAt; the phase there is POSTSHOW anyway, but this
    // asserts the floor holds independent of the phase check as a defense in depth.
    expect(canCheckIn(screening, presentation, issued, makeOperationalState(), atFeatureOffset(screening, 7_500_000))).toBe(
      false,
    );
  });

  it("refuses check-in for a canceled or aborted screening", () => {
    const canceled = makeScreening({ status: "canceled" });
    const screening = makeScreening();
    const aborted = makeOperationalState({ operatorOverride: "ABORTED" });
    expect(canCheckIn(canceled, presentation, issued, makeOperationalState(), atFeatureOffset(canceled, 0))).toBe(
      false,
    );
    expect(canCheckIn(screening, presentation, issued, aborted, atFeatureOffset(screening, 0))).toBe(false);
  });

  it("allows check-in under CURTAIN_HELD — the room can still receive guests during a fault", () => {
    const screening = makeScreening();
    const held = makeOperationalState({ operatorOverride: "CURTAIN_HELD" });
    expect(canCheckIn(screening, presentation, issued, held, atFeatureOffset(screening, 0))).toBe(true);
  });
});

const ALL_PHASES: readonly Phase[] = [
  "DRAFT",
  "SCHEDULED",
  "DOORS_OPEN",
  "HOUSE_CLOSING",
  "PRESHOW",
  "FEATURE",
  "CREDITS",
  "POSTSHOW",
  "ENDED",
  "CANCELED",
];

const ALL_STATUSES: readonly OperationalStatus[] = ["HEALTHY", "DEGRADED", "CURTAIN_HELD", "ABORTED"];

const GRANT_ISSUABLE = new Set<Phase>(["DOORS_OPEN", "HOUSE_CLOSING", "PRESHOW", "FEATURE", "CREDITS"]);

describe("canStartPlayback — full phase × operationalStatus boundary matrix", () => {
  for (const phase of ALL_PHASES) {
    for (const status of ALL_STATUSES) {
      const expected = GRANT_ISSUABLE.has(phase) && (status === "HEALTHY" || status === "DEGRADED");
      it(`phase=${phase}, status=${status} → ${expected}`, () => {
        expect(canStartPlayback(phase, status)).toBe(expected);
      });
    }
  }

  it("never issues a new grant under CURTAIN_HELD — no new seat enters a held house", () => {
    for (const phase of GRANT_ISSUABLE) {
      expect(canStartPlayback(phase, "CURTAIN_HELD")).toBe(false);
    }
  });

  it("never issues a new grant under ABORTED", () => {
    for (const phase of GRANT_ISSUABLE) {
      expect(canStartPlayback(phase, "ABORTED")).toBe(false);
    }
  });
});

describe("canRenewLicense", () => {
  const screening = makeScreening();
  const presentation = makePresentation();
  const liveSession: PlaybackSession = { endedAt: null };
  const endedSession: PlaybackSession = { endedAt: new Date("2026-10-10T21:00:00.000Z") };

  it("allows renewal for a live session while HEALTHY, before featurePlaybackEndsAt", () => {
    expect(canRenewLicense(liveSession, screening, presentation, "HEALTHY", atFeatureOffset(screening, 0))).toBe(
      true,
    );
  });

  it("allows renewal under CURTAIN_HELD — this is the fix that keeps the curtain from killing the pipeline it protects", () => {
    expect(
      canRenewLicense(liveSession, screening, presentation, "CURTAIN_HELD", atFeatureOffset(screening, 0)),
    ).toBe(true);
  });

  it("refuses renewal under ABORTED, immediately — even though bearer access elsewhere has its own separate expiry", () => {
    expect(canRenewLicense(liveSession, screening, presentation, "ABORTED", atFeatureOffset(screening, 0))).toBe(
      false,
    );
  });

  it("refuses renewal for a session that has already ended", () => {
    expect(canRenewLicense(endedSession, screening, presentation, "HEALTHY", atFeatureOffset(screening, 0))).toBe(
      false,
    );
  });

  it("refuses renewal past featurePlaybackEndsAt with no grace configured", () => {
    expect(
      canRenewLicense(liveSession, screening, presentation, "HEALTHY", atFeatureOffset(screening, 7_500_000)),
    ).toBe(false);
  });

  it("honours an explicit grace window past featurePlaybackEndsAt", () => {
    const withGrace = { graceMs: 60_000 };
    expect(
      canRenewLicense(liveSession, screening, presentation, "HEALTHY", atFeatureOffset(screening, 7_530_000), withGrace),
    ).toBe(true);
    expect(
      canRenewLicense(liveSession, screening, presentation, "HEALTHY", atFeatureOffset(screening, 7_560_001), withGrace),
    ).toBe(false);
  });

  it("refuses renewal under DEGRADED past the upper bound just like HEALTHY", () => {
    expect(
      canRenewLicense(liveSession, screening, presentation, "DEGRADED", atFeatureOffset(screening, 7_500_000)),
    ).toBe(false);
  });
});
