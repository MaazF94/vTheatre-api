import { describe, expect, it } from "vitest";
import { decideDriftAction } from "../src/drift.js";

// authoritativePositionMs is held constant; playerPositionMs varies to produce
// the desired drift = player - authoritative (positive = ahead).
const AUTH = 1_000_000;

function withDrift(driftMs: number) {
  return decideDriftAction(AUTH + driftMs, AUTH);
}

describe("decideDriftAction — sign and branch precedence", () => {
  it("does nothing within ±0.5s, ahead and behind separately", () => {
    expect(withDrift(500)).toEqual({ kind: "none", driftMs: 500 });
    expect(withDrift(-500)).toEqual({ kind: "none", driftMs: -500 });
    expect(withDrift(0)).toEqual({ kind: "none", driftMs: 0 });
  });

  it("nudges when ahead, at a rate below 1 (slow down)", () => {
    const action = withDrift(1000);
    expect(action.kind).toBe("nudge");
    if (action.kind === "nudge") {
      expect(action.playbackRate).toBe(0.97);
      expect(action.playbackRate).toBeLessThan(1);
    }
  });

  it("nudges when behind, at a rate above 1 (speed up) — this is the sign the design depends on", () => {
    const action = withDrift(-1000);
    expect(action.kind).toBe("nudge");
    if (action.kind === "nudge") {
      expect(action.playbackRate).toBe(1.03);
      expect(action.playbackRate).toBeGreaterThan(1);
    }
  });

  it("a suite that only tested 'behind' would never catch a sign error — both directions are asserted independently", () => {
    const ahead = withDrift(1500);
    const behind = withDrift(-1500);
    expect(ahead.kind).toBe("nudge");
    expect(behind.kind).toBe("nudge");
    if (ahead.kind === "nudge" && behind.kind === "nudge") {
      expect(ahead.playbackRate).not.toBe(behind.playbackRate);
      expect(ahead.playbackRate).toBeLessThan(1);
      expect(behind.playbackRate).toBeGreaterThan(1);
    }
  });

  it("hard seeks when drift exceeds 2.0s, ahead and behind", () => {
    expect(withDrift(2001)).toEqual({ kind: "seek", driftMs: 2001 });
    expect(withDrift(-2001)).toEqual({ kind: "seek", driftMs: -2001 });
  });

  it("terminates as tamper only when far AHEAD (> 30s) — being far behind is a stall, not tamper", () => {
    expect(withDrift(30_001)).toEqual({ kind: "terminate", driftMs: 30_001, reason: "tamper" });
    // 40s behind is a severe but legitimate stall: hard seek, never tamper.
    expect(withDrift(-40_000)).toEqual({ kind: "seek", driftMs: -40_000 });
  });

  it("evaluates the tamper branch BEFORE the generic hard-seek branch — a 35s-ahead drift must not be shadowed by |drift|>2s", () => {
    const action = withDrift(35_000);
    expect(action.kind).toBe("terminate");
  });

  it("exact boundary values: 0.5s does not nudge, 2.0s does not (yet) hard-seek, 30s ahead does not (yet) tamper", () => {
    expect(withDrift(500).kind).toBe("none");
    expect(withDrift(2000).kind).toBe("nudge"); // |2000| is not > 2000 — one tick short of hard-seek
    expect(withDrift(30_000).kind).toBe("seek"); // > 2000 but not > 30_000 — hard-seek, not yet tamper
  });

  it("just past each boundary flips the decision", () => {
    expect(withDrift(501).kind).toBe("nudge");
    expect(withDrift(2001).kind).toBe("seek");
    expect(withDrift(30_001).kind).toBe("terminate");
  });
});
