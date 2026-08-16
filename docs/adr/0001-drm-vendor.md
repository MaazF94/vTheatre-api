# 0001 — DRM vendor

**Status:** Open. Resolved by spike B1, **before** any work porting the v1 licence-token builder.

## Context

v1 used PallyCon, with ~200 lines of real token-building logic in Java and roughly twenty
policy classes that were never actually wired up (the token was built with an empty policy).
The keys are compromised and being rotated regardless, so there is no switching cost in
credentials — only in code we have not written yet.

## Options

- **Stay with PallyCon.** Lowest-risk port; the token builder is understood.
- **AWS-native SPEKE + another vendor** (EZDRM, Axinom, or similar).

## Decision drivers

- Pricing at premiere scale and at Phase-2 scale.
- SPEKE fit with the MediaConvert packaging path in `architecture.md`.
- FairPlay support quality — this is where browser DRM most often disappoints.
- **Forensic watermarking roadmap**, which is what Tier 3 eventually needs.
- Whether the vendor's licence policy can express the `featurePlaybackEndsAt` bound we require.

## Consequences

Blocks M4 and M5. Do not port the Java token builder until this is decided — porting first
would create sunk cost pointing at one answer.
