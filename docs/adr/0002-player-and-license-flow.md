# 0002 — Player and licence flow

**Status:** Open. Resolved by spike B2 with a **real vendor test asset**, not a stub proxy.

## Context

The plan assumes Shaka Player: mature EME across Widevine / PlayReady / FairPlay, good CMAF
support, and scriptable request/response filters — the last of which is what routes every
licence call through our proxy.

## What the spike must produce

1. Playback verified in **Chrome, Safari, Edge and Firefox**, on macOS and Windows.
2. The **device/browser capability matrix** that `architecture.md` §D.7 depends on. The tier
   table deliberately does not name browsers; this matrix is where that information lives, and
   it is re-verified each release.
3. A **count and timing of licence requests** across all three DRM systems — the input to
   [ADR 0004](./0004-licence-token-shape.md).
4. Confirmation that the T+0 seam holds: no `loadstart`, no fresh initial licence acquisition,
   no audible gap.

## Consequences

Blocks M4/M5 design. A negative result here is valuable and cheap; the same result discovered
during M6 is neither.
