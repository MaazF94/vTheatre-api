# @vtheatre/domain

> The most important package in the product. Pure, I/O-free TypeScript — no
> `Date.now()`, no globals, no side effects. Everything else calls this; this
> calls nothing.

See [`docs/domain-model.md`](../../docs/domain-model.md) for the full specification
this package implements.

## What's here

| Module | What it answers |
|---|---|
| `screening-clock.ts` | What phase is a screening in right now, and where in the presentation timeline is the player? (`derivePhase`, `presentationPositionMs`, `nextTransition`, `validatePresentationTiming`) |
| `policies.ts` | The four canonical authorization decisions — set membership, never an ordinal phase comparison (`isSalesWindowOpen`, `canCheckIn`, `canStartPlayback`, `canRenewLicense`) — plus `effectiveOperationalStatus` |
| `clock-sync.ts` | The client-side half of the server-authoritative clock: NTP-style offset calculation, monotonic anchoring, outlier rejection |
| `drift.ts` | What to do when a player's position disagrees with the authoritative one (`decideDriftAction`) |

## Design rules

1. **No I/O, ever.** Every function takes its inputs as arguments — including
   `now`. This is what makes the same code run identically on the server
   (authoritative) and the client (predictive), and what makes it exhaustively
   testable without mocking a clock.
2. **Set membership, never `>=`.** A phase comparison like `phase >= DOORS_OPEN`
   silently admits every later phase too, including `ENDED`. Every policy checks
   membership in an explicit, named set.
3. **Every duration is milliseconds.** `_s`-suffixed fields (as authored in the
   database) are converted once, at the boundary of whichever function reads
   them — never compared against a millisecond value directly.
4. **Two writers, two columns.** `derivedHealth` (system, from telemetry) and
   `operatorOverride` (operator only, with a reason) are never merged into one
   mutable field — see `effectiveOperationalStatus`.

## Commands

```
pnpm test              # vitest
pnpm test:coverage      # thresholds: 95% lines/statements/functions, 90% branches
pnpm typecheck
pnpm build
```
