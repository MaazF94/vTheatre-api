# vTheatre 2.0 — Architecture

> **Status: Architecture approved.** M−1, containment, and technical validation are
> authorized. Commerce/media production implementation remains gated on the M−1 gate and the
> spike outcomes. See [`roadmap.md`](./roadmap.md).

> Part of the vTheatre 2.0 document set: [product-spec](./product-spec.md) ·
> [architecture](./architecture.md) · [data-and-api](./data-and-api.md) ·
> [roadmap](./roadmap.md) · [legacy-audit](./legacy-audit.md) ·
> [runbook-screening](./runbook-screening.md) · [ADRs](./adr/)

## Foundational decisions

These were settled before the plan was written and everything downstream assumes them.

| Decision | Choice |
|---|---|
| MVP clients | **Web only** — responsive, production-quality. Share link → checkout → ticket → screening, no install. Playback/entitlement/screening-state decoupled from the web client so TV (first) and mobile (second) clients drop in later without touching the domain model. |
| DRM posture | Do **not** treat browser DRM as indie-only. Define explicit resolution/output tiers driven by DRM + device capability and future distributor requirements. |
| Backend | **TypeScript modular monolith: NestJS on Fastify + PostgreSQL.** Port valuable logic from Java; do not preserve Java for reuse alone. Media/DRM infra stays separable. No microservices, no Go, until real scale justifies extraction. |
| Payments | **Stripe Checkout + Stripe Connect** for web MVP, behind a pluggable `PaymentRail` interface. **vTheatre owns Orders, Tickets, entitlement, refunds and access.** Stripe/Apple/Google/RevenueCat are payment-validation mechanisms, never the source of truth. Defer concrete native billing until native apps are actually built, and re-read store rules then. |
| Showtime | **One absolute UTC instant per Screening** (`starts_at timestamptz`), rendered in the viewer's local timezone. Optional `display_timezone` for promotional copy only. No auto-generated regional showtimes in MVP — multiple performances = multiple Screening rows. **All state and position derive from server time, never the client clock.** |

---

# D. Technical Architecture

## D.1 System

```mermaid
flowchart TB
  subgraph Clients
    W["Web app<br/>Next.js + Shaka Player"]
    X["Operator console<br/>Next.js — vTheatre staff"]
    TV["TV clients — Phase 2"]
  end
  subgraph API["apps/api — NestJS on Fastify"]
    CAT[catalog]
    TIK[ticketing]
    PAY["payments · PaymentRail"]
    SCR["screening · clock + state machine"]
    PLB["playback · grants + license proxy"]
    LIV["live · WS presence, house msgs, Q&A"]
    EXH[exhibitor]
    ANA[analytics]
  end
  subgraph Data
    PG[(PostgreSQL)]
    RD[(Redis<br/>presence · sessions · locks)]
  end
  subgraph Media["Media plane — separable"]
    S3[(S3 mezzanine + output)]
    MC[MediaConvert]
    CF[CloudFront]
    DRM["DRM vendor<br/>PallyCon / SPEKE"]
  end
  W --> API
  X --> API
  TV -.-> API
  API --> PG
  API --> RD
  PLB --> DRM
  EXH --> MC
  MC --> S3 --> CF
  W -- manifest + segments --> CF
  W -- license request --> PLB
  PAY <--> ST[Stripe]
```

**One deployable API.** Modules are enforced boundaries (own services, own tables, cross-module
access only via a published module interface), so `live` or `playback` can be extracted later
without a rewrite. We do not extract until load requires it.

## D.2 Frontend

- **Next.js (App Router) + TypeScript + Tailwind.** Server components for marketing/catalog
  (fast, indexable share links — critical for a premiere), client components for the auditorium.
- **Player: Shaka Player** (pending the M-1 spike, §K.0). Mature EME across Widevine /
  PlayReady / FairPlay, good CMAF support, and scriptable license request/response filters —
  which is what lets every license call route through our proxy.
- ⚠ **One media element for the whole performance.** Created inside the `Take your seat`
  gesture handler at ▣ **`DOORS_OPEN`**, kept mounted through the end of credits. Never
  recreated, never re-sourced. This is what satisfies autoplay policy *and* removes any
  asset switch at T+0.
- The auditorium is a **state machine driven by the server**, not by the video element. The
  video element follows `ScreeningClock`; it never informs it.
- `packages/domain` holds the clock and state machine as pure isomorphic TS — the server is
  authoritative, the client runs the identical code seeded from server samples so countdowns
  render smoothly between heartbeats without ever trusting the local wall clock.

## D.3 Backend

NestJS on the **Fastify** adapter. Modules: `identity`, `catalog`, `exhibitor`, `screening`,
`ticketing`, `payments`, `playback`, `live`, `analytics`, `notifications`.

- **PostgreSQL 16** via **Drizzle ORM** (typed, SQL-first, migrations as first-class files —
  directly fixes the v1 "schema exists only in RDS" failure).
- **Redis** for presence sets, playback-session lease caching and rate limiting. ◆ **Not
  capacity** — reservations are transactional rows in Postgres (§D.6). *Postgres owns durable
  invariants; Redis owns speed and ephemerality.*
- **BullMQ** on Redis for jobs: transcode polling, email, ◆ **lifecycle notifications,
  reports and scheduled observations** — never phase mutation (§D.8), since phase is derived
  from time.
- **Zod** contracts in `packages/contracts`, shared by API and both frontends; OpenAPI
  generated from them.

## D.4 Media pipeline

```mermaid
sequenceDiagram
  participant E as Operator (with the exhibitor)
  participant API
  participant S3
  participant MC as MediaConvert
  participant DRM as DRM key service (SPEKE)
  participant CF as CloudFront
  E->>API: request upload
  API->>S3: presigned multipart URL (mezzanine bucket)
  E->>S3: upload master
  API->>MC: job — CMAF, multi-bitrate, DASH + HLS
  MC->>DRM: SPEKE key request (one content key per presentation)
  DRM-->>MC: keys + PSSH/DRM signaling
  MC->>S3: packaged output (encrypted)
  MC-->>API: EventBridge → asset READY
  API->>CF: (origin already configured)
```

**Static packaging with MediaConvert** rather than v1's live MediaPackage path: screenings are
scheduled, so packaging once and serving from CloudFront is cheaper, faster to start, and
simpler. Manifests and segments are protected by **CloudFront signed cookies** rather than v1's
60-second per-object signed URLs — a manifest references hundreds of segments, and cookies
authorize the whole collection without rewriting a single media URL.

⛬ **Specifically a custom policy**, not a canned one, scoped as:

| Field | Value |
|---|---|
| Resource | `/presentations/{presentationId}/*` — the performance, nothing else |
| `DateLessThan` | ✦ **`featurePlaybackEndsAt` + small operational grace** — *not* event end |
| `DateGreaterThan` | doors open − small grace |
| `IpAddress` | ⛬ **not set** |

### ✦ The film ends before the room does

Revision 5 scoped both the CDN cookies and the DRM licence TTL to *screening end*, which
includes the post-show. That leaves a real window: someone holding an already-issued licence
and valid cookies keeps access to the encrypted feature segments throughout the Q&A, even
though the API would refuse them a new playback session. Two different instants had been
conflated:

```
featurePlaybackEndsAt = starts_at + feature_duration_ms
eventEndsAt           = featurePlaybackEndsAt + (postshow_duration_s × 1000)   // ✧ ms
```

| Scoped to | Ends at |
|---|---|
| DRM licence upper bound | `featurePlaybackEndsAt` + small grace |
| CDN media authorization | `featurePlaybackEndsAt` + small grace |
| Q&A, presence, event session | `eventEndsAt` |

This makes the security model say exactly what the product says: **the feature ended, the film
becomes unavailable after the bounded grace period, and the room is still open.** Nothing in the post-show needs permission to fetch feature
segments, so it does not get one.

IP binding is available and AWS suggests it where practical, but it is operationally hostile
to exactly the audience we want: phones changing towers, corporate NAT, VPNs, ISP re-issues. A
premiere is the worst possible place to discover that a paying attendee's segments started
403ing because their carrier rotated an address mid-film. **Territory is enforced continuously
at the license and heartbeat layers** (§J), which is both stricter and recoverable — the
right place for it.

### ⚠ The presentation is one continuous timeline

The first draft had pre-show and feature as separate `film_asset`s switched at T+0. That
cannot meet a ±1s start: swapping source at an exact instant costs a manifest fetch, an EME
negotiation and a license round-trip precisely when 1,200 people are watching. So:

> ⛬ **A Presentation is an immutable packaged performance timeline belonging to a Screening —
> not the Film, and not a reusable film-level asset.** House ambience, pre-show and feature
> are concatenated into one encode, one content key, one manifest, one timeline, and
> **position 0 is doors open**.

⛬ **Why it belongs to the Screening.** Friday's 8pm has the director's introduction;
Saturday's has a festival ident and a different intro. Same Film, different performance. The
schema therefore reads `presentations.screening_id`, and **multiple Presentations may
reference the same Film** through their source assets. Once a Screening is published its
Presentation is frozen — changing the pre-show means a new Presentation, which is correct: a
performance that has already sold tickets should not silently change shape.

⛬ **Why position 0 is doors open, not the pre-show.** This is what makes `Take your seat` a
legitimate autoplay gesture (§C.2) — there is real, authorized, protected media to start at
the instant of the click, half an hour before the audio actually matters.

Late-entry position then reduces to arithmetic on a timeline already loaded and already
licensed:

```
presentationPositionMs =
  clamp((serverNow − screening.starts_at) + feature_start_offset_ms,
        0, presentation_duration_ms)
```

◆ **The invariant, stated correctly.** Position 0 *is* doors open, so the distance from
position 0 to the feature is exactly the distance from doors to T:

```
feature_start_offset_ms  =  doors_open_offset_s × 1000        ← the defining identity

doors_segment_duration_ms =  feature_start_offset_ms
                          −  house_closing_duration_ms
                          −  preshow_duration_ms              ← the remainder, derived
```

Revision 3 had this backwards — it defined `feature_start_offset_ms` as the *sum* of the three
segments and then asserted `doors_open_offset_s × 1000 === doors_segment_duration_ms`, which
is only true when the countdown and pre-show have zero length. The ambience segment is
whatever is left after the countdown and pre-show are subtracted from the doors-to-feature
window.

✧ **The invariant, stated precisely** (Revision 7's "nothing is ever re-licensed" contradicted
the short-renewable-licence option that bounds abort revocation — both cannot be true):

> **One media element, one manifest, one EME/DRM session for the whole performance. No phase
> transition causes a source reload or a fresh *initial* licence acquisition. Vendor-directed
> licence *renewal* within that same session is expected and allowed.**

Nothing switches, nothing reloads, no new DRM session — not at doors, not at T+0. The cost
is a longer encode (the doors segment is a near-static slate at minimal bitrate) and a
re-encode whenever the pre-show changes, which for an operator-assisted first event is a
non-issue.

**Scaling path** (Phase 2, when re-encoding per screening stops being acceptable): DASH
multi-period / HLS discontinuity with a shared content key, so the pre-show becomes a distinct
period on the same presentation timeline. Same player, same session, same license — still no
teardown. **Fallback if neither proves workable in the spike:** keep separate assets but
pre-fetch the feature manifest and pre-acquire its license during the pre-show, so T+0 is a
buffer-level switch on a warm pipeline. The ±1s criterion is a spike deliverable, not an
assumption.

## D.5 Server-authoritative screening clock

The single most important subsystem. Three layers:

**1 — Clock sample, anchored to a monotonic timer.** ⚠ The first draft used
`serverNow() = Date.now() + offset`. That is unsafe: an offset captured once does not absorb a
*later* change to the system clock, so `Date.now()` jumps and the derived time jumps with it —
falsifying this plan's own "±10 minutes of device skew changes nothing" criterion. Anchor
every accepted sample to `performance.now()`, which is monotonic and unaffected by wall-clock
changes:

◆ **And it must be NTP-style, not send-stamp-at-receipt.** Revision 3 anchored the server's
send timestamp to the client's *receipt* moment, which is systematically **late by one-way
latency** — and a median across samples removes outliers, not a bias present in every sample.
On a throttled connection that alone can blow the accuracy budget while everything is working
correctly. So the endpoint returns both server stamps and the client does the standard
four-timestamp calculation:

```ts
// ▣ All four timestamps must be in the SAME UNIT — epoch milliseconds.
// performance.now() is milliseconds since timeOrigin, NOT an epoch value,
// so it cannot be subtracted from a server epoch stamp directly.
const clientEpochNow = () => performance.timeOrigin + performance.now();

// GET /v1/time → { requestId, serverReceivedAtEpochMs, serverSentAtEpochMs }
//   t0 = clientEpochNow() at send        t3 = clientEpochNow() at receive
//   t1 = serverReceivedAtEpochMs         t2 = serverSentAtEpochMs

const rtt    = (t3 - t0) - (t2 - t1);           // transit only; server time drops out
const offset = ((t1 - t0) + (t2 - t3)) / 2;     // NTP clock offset

type ClockSample = {
  serverEpochAtReceipt: number;   // t3 + offset — server time at the moment of receipt
  monoAtReceipt: number;          // performance.now() at t3 — the monotonic anchor
};

const serverNow = (s: ClockSample) =>
  s.serverEpochAtReceipt + (performance.now() - s.monoAtReceipt);
```

▣ `clientEpochNow()` is used **only** to compute the offset at sample time. Everything
afterwards advances on `performance.now()` alone, so a later wall-clock change cannot move
`serverNow()`.

`serverReceivedAtEpochMs` is stamped as early as possible in the handler and `serverSentAtEpochMs` as late as
possible, so `(t2 − t1)` is genuine server processing time and drops out of the RTT. Uncached,
uncompressed. The client takes 5 samples, discards those with the highest RTT, and keeps the
median offset — outlier rejection now removes jitter from an estimate that is no longer biased
to begin with.

**Resample on:** a 60s interval; `visibilitychange` to visible; any detected discontinuity
between wall-clock delta and monotonic delta (the sleep/wake and clock-change signal); and
immediately before requesting a playback grant. A sample whose RTT exceeds 2s is discarded
rather than used.

▣ **What NTP does and does not fix.** It removes bias when the forward and return paths are
roughly symmetric, and it excludes server processing time. It **cannot** detect path
asymmetry — with a 200 ms forward and 50 ms return leg, the estimate is off by ~75 ms and no
amount of sampling reveals it. Preferring the lowest-RTT samples reduces the exposure because
asymmetry is bounded by RTT. The four tests, stated honestly:

| Test | Expectation |
|---|---|
| Symmetric latency (both legs equal) | No systematic bias |
| Large server processing delay | Excluded from RTT; no effect on offset |
| **Asymmetric latency** | Bounded error, **measured and recorded** — not zero |
| Sample selection | Lowest-RTT samples preferred, shrinking worst-case asymmetry error |

This is tolerable precisely because the client clock never decides anything: admission,
position and drift are all server-side. A 75 ms client estimation error affects how smoothly a
countdown animates, not who gets in or where the film is.

**Testing note:** these are I/O-shaped and get their own suite with simulated latency and
asymmetry — kept **separate** from the pure phase-machine tests in `packages/domain`, which
must remain I/O-free and deterministic.

**2 — Authoritative position.** The client never computes the position it is allowed to see.
Every playback grant and every heartbeat returns it, computed server-side:

```
presentationPositionMs =
  clamp((serverNow − screening.starts_at) + feature_start_offset_ms,
        0,
        presentation_duration_ms)
```

Client-side `serverNow()` exists only to render countdowns smoothly *between* heartbeats and
to detect drift. It never decides admission and never decides position.

**3 — Drift correction.** Each 10s heartbeat compares the player's `currentTime` to the
authoritative position:

★ **`drift = playerPosition − authoritativePosition`** — positive means the player is *ahead*.
Branches are evaluated **top to bottom**, so the tamper case is tested before the generic
large-drift case rather than being shadowed by it:

| Drift | Action |
|---|---|
| `drift > +30s` | **terminate session, log tamper event** — evaluated first |
| `\|drift\| > 2.0s` | hard seek |
| `0.5s < \|drift\| ≤ 2.0s` | `playbackRate` nudge — 0.97 when ahead, 1.03 when behind — inaudible |
| `\|drift\| ≤ 0.5s` | none |

Ahead and behind are tested separately; a suite that only injects "behind" would never catch a
sign error, and a sign error here silently doubles drift instead of correcting it.

This is a genuine upgrade on v1's single, never-repeated seek.

⛬ **The heartbeat carries the telemetry.** There is no separate analytics beacon — the client
sends one message and the *server* decides what is worth persisting (§G), keeping retention
policy server-side where it can be changed without shipping a client:

```jsonc
{ "sessionId": "…", "positionMs": 3829102, "bufferedAheadMs": 18421,
  "rebufferCountDelta": 0, "droppedFramesDelta": 3, "playerState": "playing" }
```

## D.6 Payments

`PaymentRail` interface in the `payments` module:

```ts
interface PaymentRail {
  createCheckout(order: Order): Promise<CheckoutHandoff>;
  verifyAndSettle(evidence: RailEvidence): Promise<SettlementResult>;
  refund(order: Order, reason: RefundReason): Promise<RefundResult>;
}
```

MVP implements `StripeRail` only — **Stripe Checkout** for purchase, **Stripe Connect** for
exhibitor onboarding and payout. **Price is always resolved server-side from the Screening
row** — never accepted from the client (fixes S3). Idempotency keys on order creation;
webhooks, never the browser redirect, are the settlement truth.

**vTheatre owns entitlement.** A `Ticket` is granted by an `Order` reaching `PAID` and revoked
by a refund — the rail only supplies evidence. When native clients arrive, an additional rail
implements the same interface and the domain model does not change. Concrete native billing
is deliberately deferred until those apps exist and the then-current store rules are re-read.

### ⚠ Charge topology and who is the merchant

A destination charge with `application_fee_amount` + `transfer_data` settles to **exactly one**
connected account. The Phase-3 vision has three parties (platform, exhibitor, rights holder),
which needs separate charges and transfers. Rather than build for three and ship for one:

> **MVP *candidate* — destination charge, single destination.** vTheatre is the platform and
> takes `application_fee_amount`; the **exhibitor** is the sole connected destination and
> settles with any rights holder off-platform. The `revenue_splits` and `ledger_entries`
> tables exist from day one so the multi-party path is a code change, not a migration.

> ⛬ **Do not finalize destination charges until transfer timing and merchant of record are
> settled commercially.** A destination charge transfers to the connected account on capture —
> which directly contradicts the "hold funds until the show actually runs" posture recommended
> below. Those two cannot both be true. If we want to hold, the topology is separate charges
> and transfers, or another Connect configuration entirely. This is an M−1 decision, and it is
> the reason M3 depends on the gate.

**These are business decisions, not engineering ones, and they gate M3** (moved into the
pre-M0 gate, §K.0): merchant/business of record; who bears chargebacks, refunds and negative
balances; sales-tax/VAT responsibility and registration; whether funds transfer at purchase or
after the screening successfully completes (holding until the show runs is far safer for a
platform whose product can fail publicly); and the partial-refund policy.

### ⚠ Capacity holds vs. Stripe's session floor

The first draft held capacity for 10 minutes. **Stripe Checkout Sessions cannot expire sooner
than 30 minutes**, so a released hold plus a still-payable session is a live oversell path.
Fix:

- Capacity is held by a transactional **`capacity_reservation`** row in Postgres — not a Redis
  key — so the invariant survives a Redis flush.
- ✦ **One absolute instant, shared.** The invariant is *not* "exactly 30 minutes" — it is that
  the Stripe session expiry and the reservation expiry are **the same absolute timestamp**.
  Compute `checkoutExpiresAt = now + checkoutWindow` once, before either call, and pass it to
  both. `checkoutWindow` sits comfortably **above** the provider minimum (35 minutes against a
  30-minute floor) so the seconds spent reaching Stripe can never push the session below it.
- Reservations are released by the `checkout.session.expired` webhook, with a sweeper for
  missed webhooks.
- ⛬ **The reservation is consumed in the same transaction that issues the ticket.** Revision 2
  said the live count was "issued tickets + unreleased unexpired reservations", which
  double-counts a seat during the window where a paid order has both. The invariant is:

  ▣ **and inventory-bearing status must be defined explicitly**, because "non-void" was wrong:
  a fully refunded ticket becomes `revoked`, which is not `void`, so it went on consuming a
  seat *and* the unique index went on blocking the buyer from ever purchasing again. One
  predicate, used in both places:

  ```sql
  -- inventory-bearing statuses
  status IN ('issued', 'admitted', 'used')
  ```

  ```
  available = capacity
            − active reservations for UNPAID orders
            − tickets whose status is inventory-bearing
  ```

  A ticket refunded before doors becomes `revoked`, **returns its seat to inventory, and lets
  that person buy again** — which is the obvious correct behaviour and was previously
  impossible.

  ```sql
  BEGIN;
    SELECT ... FROM screenings WHERE id = $1 FOR UPDATE;   -- serialize the capacity scope
    -- verify the reservation is still active and unconsumed
    UPDATE orders SET status = 'paid' WHERE id = $2;
    INSERT INTO tickets (...);
    UPDATE capacity_reservations SET released_at = now() WHERE order_id = $2;
  COMMIT;
  ```

  A seat is a reservation *or* a ticket, never both and never neither. If capacity is somehow
  exceeded, the payment is refunded immediately and the buyer told plainly — overselling a
  fixed-capacity room must fail loudly, not quietly.

### ✧ Zero-price screenings bypass the rail entirely

Free showings (price 0) are in scope from v1 and Stripe Checkout is pointless for them — a
`$0` Session is friction with no purpose. A free ticket is issued **transactionally, under the
same capacity lock**, with no rail involvement at all:

```
BEGIN; lock screening capacity scope; verify available > 0;
       order → 'paid' (total 0, rail 'none'); INSERT ticket;
       INSERT outbox(confirmation);  COMMIT;
```

Same entitlement, same capacity invariant, same confirmation path — just no payment. The
abuse controls below matter *more* here, not less, since the attacker's cost is zero.

### ✦ Reservation abuse — inventory denial

Because a seat is held *before* payment, a script can loop `POST /orders` and hold most of a
scarce screening for the full checkout window at zero cost. For a product whose entire pitch is
*"47 tickets remaining"*, that is a cheap and effective attack on the launch night itself.
Minimum controls, in M3 — not a fraud platform, just the obvious locks:

- Rate limit `POST /orders` per IP and per `client_instance_id`.
- **One active unpaid reservation per (email, screening)**, and per (user, screening).
- Idempotent order creation (the `idempotency_key` unique constraint), so retries never
  multiply holds.
- A challenge (CAPTCHA or similar) when reservation velocity on a screening looks abnormal.
- **Operator visibility**: unpaid-reservation volume surfaced on the live dashboard, with a
  bulk-release action. If someone does attack the premiere, the operator can see it and act.

**MVP accepts instant payment methods only** (cards and wallets). Delayed-notification methods
require handling `checkout.session.async_payment_succeeded` / `_failed` as distinct settlement
outcomes; that is Phase 2, and until then the method list is explicitly restricted rather than
left to Stripe's defaults.

### ⚠ Guest checkout, defined end to end

The first draft required `order.user_id` but collected no email — unbuildable. The flow:

1. `POST /orders` **requires `email`** alongside `screeningId`.
2. ◆ **A saga, not a transaction.** Revision 3 said the order, the reservation and the Checkout
   Session were created "in one transaction" — impossible, since a Postgres transaction cannot
   enclose a Stripe API call. Instead:

   ✦ **And step ① must itself hold the capacity scope.** Revision 5 fixed settlement but left
   an earlier race: two simultaneous buyers could each insert a reservation for the last seat,
   with the conflict only surfacing at settlement — where the loser gets *"thank you for
   paying; we sold your seat to someone else."* Protect both ends.

   ```
   ① TX: SELECT ... FROM screenings WHERE id = $1 FOR UPDATE;   ← lock the capacity scope
          verify available > 0 (inventory tickets + active reservations);
          find-or-create provisional user;
          INSERT order (status='creating_checkout') + capacity_reservation.  COMMIT.
   ② Stripe: create Checkout Session with a DETERMINISTIC idempotency key
          derived from order.id — a retry can never mint a second session.
   ③ TX: store rail_ref + checkout_url; order → 'pending'.  COMMIT.
   ④ ✧ Failure handling is THREE cases, not one — collapsing them oversells the room:
        (a) definitive creation failure (4xx, validation) → order 'failed', RELEASE
        (b) timeout / unknown outcome        → KEEP the reservation, replay ② with
                                               the same idempotency key
        (c) Stripe succeeded, ③ failed       → KEEP 'creating_checkout' and KEEP the
                                               reservation; only the sweeper may resolve it
      A payable Session must never outlive its seat.
   ⑤ Sweeper: reconcile anything stuck in 'creating_checkout' past a short TTL by
          REPLAYING THE IDENTICAL create request with the same idempotency key —
          Stripe returns the cached original while its idempotency window holds.
          Past that window, reconcile by client_reference_id / metadata.
          Adopt the session if one exists; cancel and release if not.
   ```

   ▣ There is no "look up an object by idempotency key" operation in Stripe — the key only
   makes a *repeat of the same request* safe.

   ✧ **Nor can Sessions be listed by `client_reference_id` or metadata** — the list endpoint
   filters by PaymentIntent, customer, creation window and status, not by our identifiers. So
   "reconcile by `client_reference_id`" means *scanning a bounded creation window and matching
   locally*, not a direct lookup. Therefore:

   - The **automatic sweeper runs strictly inside the provider's idempotency window**, where
     replaying the create request returns the original Session.
   - Anything older becomes an **operator reconciliation task** surfaced in the console.
     Rare ambiguity should be resolved by a human, not guessed at by a cron job.
   - ✧ **Release is never the first step.** Bulk-release, cancellation and sweeping must
     *expire the provider Session, confirm the expiry, then* release the database reservation —
     in that order, or the same oversell reopens through the back door.

   The reservation is taken **before** the external call, so the seat is never sold twice even
   if Stripe is slow; the cost is a briefly-held seat on a failed session, which the sweeper
   returns.
3. ▣ **Webhook settlement — dedup *inside* the transaction.** An earlier draft inserted the
   dedup row and committed it *before* the settlement transaction. A crash in between is
   catastrophic and silent: Stripe's retry sees the event already recorded, stops, and **the
   customer has paid for a ticket that was never issued.** The dedup insert must share a fate
   with the work it guards.

   ```
   ── outside any transaction — no locks held during network I/O ──
   ① Verify the signature against Fastify's UNMODIFIED RAW BODY (register a
      content-type parser that preserves it; a JSON-parsed body will not verify).
   ② ★ Retrieve and normalize the Stripe objects this event needs, BEFORE opening
      the transaction. Revision 6 did this inside the switch, i.e. while holding
      row locks across a network call.

   ── one transaction ──
   ③ BEGIN
   ④   INSERT INTO payment_events (stripe_event_id, type, received_at)
         ON CONFLICT DO NOTHING;          -- 0 rows ⇒ handled ⇒ COMMIT, return 200
   ⑤   SELECT ... FROM orders WHERE id = $1 FOR UPDATE;
   ⑥   -- ✧ RECORD THE FACT the event carries; do not transition blindly
         checkout.session.completed → paid_amount_minor, payment_intent_id, charge_id
         checkout.session.expired   → session_expired_at
         refund.created/.updated/   → ⌘ UPSERT refund BY rail_ref (an update revises the
           .failed                       same provider fact, it does not create a new one)
         charge.dispute.created/    → ⌘ UPSERT dispute BY rail_ref (so dispute state
           .updated/.closed             reconciles, rather than alerting once and drifting)

   ⑦   -- ⁂ THEN DERIVE entitlement. `net > 0` is NOT the rule: it would entitle an
       --   underpayment and cannot express a free screening.
         fullyPaid = providerAmountPaid === order.total_minor
                  && providerCurrency  === order.currency
                  && providerAccount and mode (live/test) are ours
         entitled  = (order.total_minor === 0 && order.rail === 'none'
                        && order.status === 'paid')                  // free showing
                  || (fullyPaid && successfulRefundTotal < providerAmountPaid)

         if entitled and no live ticket → lock capacity scope; issue ticket
         if !entitled and a live ticket exists → ticket → 'revoked' (seat returns)
         if session expired AND providerAmountPaid == 0 → order 'expired'; release
         write ledger_entries (idempotent, see below)

   ⑧   ✧ INSERT INTO outbox ONLY for transitions that actually occurred
         (ticket issued → confirmation; ticket revoked → refund notice; …)
   ⑨   UPDATE payment_events SET processed_at = now() WHERE stripe_event_id = $1
   ⑩ COMMIT
   -- a relay drains `outbox` after commit; delivery is AT-LEAST-ONCE (see below)
   ```

   ✧ **Why facts, not transitions.** The out-of-order test — refund arriving before completion
   — was unsatisfiable under a state-transition model: there is no ticket to revoke, no
   `charge_id` recorded, and the later completion would cheerfully issue a live ticket for
   money that has already been returned. Recording each event as an independent provider fact
   and re-deriving entitlement from the aggregate makes every ordering converge on the same end
   state. A repeated `completed` for an already-paid order is then a **successful no-op**, not
   a guard failure.

   ⁂ **Validate before recording.** Session/PaymentIntent metadata, amount, currency,
   environment (live vs test) and the Connect account must all match before a settlement fact
   is written. A test-mode event or a foreign-account event must never entitle anyone.

   ⁂ **`order.status` stays a simple lifecycle** — `creating_checkout | pending | paid |
   failed | expired | canceled`. It deliberately has no `partially_refunded`, `refunded` or
   `disputed` member: those are **computed payment summaries** derived from the facts
   (`paid_amount_minor`, `refunded_total`, dispute rows), not lifecycle states. Keeping them
   apart is what stops the enum growing a member per provider edge case.

   ⁂ **Ledger writes need object-level idempotency**, or `refund.created` followed by
   `refund.updated` — or two provider events describing one object — duplicates money:

   ```sql
   UNIQUE (provider, source_type, source_id, kind, party_type, party_id)
   ```

   ✧ Prefer **`refund.created` / `refund.updated`** over `charge.refunded`: the latter's object
   is the aggregate Charge, and we need individual refund records with their own provider
   references. Set the `order_id` metadata on the **PaymentIntent as well as** the Session, so
   charge- and refund-shaped events can find their order before any completion event has been
   processed. Provider event IDs deduplicate deliveries, but the same underlying object can
   surface through more than one event, so the **domain-level unique constraints on
   `refunds.rail_ref` and `disputes.rail_ref` remain load-bearing.**

   ★ **Two failure modes this closes.** First, **ordering**: Stripe does not guarantee webhook
   order, so every handler is guarded by the order's *current* state rather than assuming a
   sequence — an `expired` event arriving after payment must never downgrade a paid order.
   Second, **the email gap**: a crash after settlement commits but before the confirmation is
   enqueued leaves a paid ticket its owner never hears about. The `outbox` row commits *with*
   the ticket, so the email is guaranteed to be **attempted** — ✧ a transactional outbox
   guarantees the message is never *lost*, not that an external provider is called exactly
   once. Honest contract: **at-least-once, with `dedupe_key` and provider idempotency
   suppressing duplicates.**

   ★ **One `rail_ref` is not enough.** Later events identify a Session, a PaymentIntent, a
   Charge, a Refund or a Dispute — different objects. Store `checkout_session_id`,
   `payment_intent_id` and `charge_id` on the order, a unique provider reference on each refund
   and dispute, and set both `client_reference_id` and an `order_id` metadata field on the
   Session. Idempotency keys are *not* durable lookup identifiers — providers prune them.

   ✦ **"Retrieve the Session and require `paid`" is a `checkout.session.completed` step, not a
   global precondition** — applying it to a refund or dispute event would reject exactly the
   events that matter most.

   If anything in ⑥–⑧ fails, ④ rolls back with it, the event is *not* recorded as seen, and
   Stripe's next retry settles it properly. A genuine duplicate delivery exits at ⑤ having
   changed nothing. The confirmation email then carries a **single-use signed claim link** —
   possession of it verifies email ownership and establishes a session on any browser,
   including one that never saw the purchase.
4. **The redirect never proves payment.** The success page polls `GET /orders/:id/status`
   using a short-lived token minted at order creation, showing *"Confirming your payment…"*
   until the webhook lands, then the ticket. A redirect that arrives before the webhook is the
   normal case, not an error case.
5. **Email typo:** the ticket is real but unreachable. The operator console can re-send to a
   corrected address before doors open (audit-logged). This is a deliberate operator-assisted
   answer for the first event, not an automated one.
6. **Email matches an existing account:** the order attaches to that account. The claim link
   still gates access, so an attacker cannot acquire someone else's ticket by typing their
   address.

### ⚠ Refunds

`order.status = 'refunded'` cannot express a partial refund. Refunds become their own
first-class rows (§G), each with an amount, a reason and a rail reference. A refund that
reduces the balance to zero revokes the ticket; a partial refund does not. Every movement is
written to `ledger_entry` so the screening report reconciles against Stripe.

## D.7 DRM, resolution and output tiers

Policy is **data on the Screening** (`drm_policy_id`), evaluated at grant time against the
client's reported capability. Not an assumption about "browser = indie".

⛬ The **Available on** column deliberately no longer names browsers. DRM availability and
robustness depend on browser × OS × CDM × hardware combinations that change with every
release; a matrix hard-coded into an architecture document is stale within a quarter and
misleads whoever reads it next.

| Tier | DRM | Max res | HDCP | Available on | Typical use |
|---|---|---|---|---|---|
| **0 — Open** | none | 1080p | — | anything | trailers, public domain, free community screenings |
| **1 — Standard** | Widevine L3 / FairPlay / PlayReady SL2000 | 1080p | not required | ⛬ combinations marked supported in the maintained capability matrix — expected to be broad | the large majority of indie, festival and creator content |
| **2 — Elevated** | Widevine **L1** / FairPlay w/ HDCP 2.2 | 2160p + HDR | required | ⛬ **only** combinations verified in the capability matrix; native TV/mobile expected to dominate | premium independent, major distributor catalogue |
| **3 — Studio** | Tier 2 + forensic watermarking, L1-only, no software fallback, secure stop | 2160p + HDR | required | **native clients only** | studio theatrical windows |

The matrix is a **living artifact produced by spike B2 (§L) and re-verified each release**, not
a claim made in advance.

### ⚠ What actually enforces a tier

The first draft said the client "attests" its capability. It cannot — anything browser
JavaScript sends can be forged, so a self-reported robustness string is worth nothing as a
security control. Two different mechanisms were conflated:

**Client capability reporting is UX gating.** Its job is to avoid selling or admitting someone
to a screening their device provably cannot play, *before* they pay. That is a real and
valuable job. It is not a security boundary and this plan no longer claims it is.

**Tier enforcement is server- and vendor-side**, and comes from four places:

| Mechanism | Enforced by |
|---|---|
| EME key-system negotiation with **required** `videoRobustness` / `audioRobustness` and `hdcpVersion` | The CDM itself — a browser that cannot satisfy the constraint fails to obtain keys. Not forgeable by page script. |
| **License policy at the DRM vendor** — output protection, security level, license TTL, persistence | The license service, keyed to our policy row. This is the authority. |
| **Rendition restriction** | The manifest served under a Tier-1 grant simply does not contain the 4K rendition, and its keys are not in that license. |
| **Tested device/browser matrix** | An explicitly maintained compatibility table, produced by the M-1 spike and re-verified per release — not inferred at runtime. |

**Tier 3 is not "a policy row plus a TV client."** ⚠ Realistically it needs vendor
certification, hardware-secure media pipelines, distributor security audits, forensic
watermarking infrastructure with an extraction service, and contractual approval from the
rights holder. The architecture keeps that path open and does not foreclose it — that is the
honest claim, and it is the one to make to distributors. TV remains the first client after web
because Tier 2 is genuinely reachable there.

## D.8 Live infrastructure

- **WebSocket** (`@nestjs/platform-ws`) per screening room: ◆ **phase and operational-status
  changes**, presence counts, curated house messages, and Q&A. Redis pub/sub for fan-out across
  API instances. ⛬ Attendee chat is Phase 2 (§C.3). ◆ **The countdown is not broadcast** — the
  client renders it from its own monotonic clock (§D.5); pushing a tick per second to 1,200
  sockets to display a number the client can already compute is pure waste, and it would make
  the countdown only as smooth as the network.
⁂ **ADR needed at the split: what "checked in" means.** `437 guests have taken their seats` is
ambiguous between *cumulative admissions* and *currently connected*, and the two diverge badly
once people close tabs. A single city-count ZSET cannot both expire individuals and keep exact
per-city totals. Resolution: **keep per-session geo membership** in a sorted set scored by last
heartbeat, trim by staleness on read, and **aggregate city counts after trimming** rather than
maintaining a second counter that drifts. The lobby shows *currently present*; the ended screen
shows *cumulative attendance* from admitted/used tickets. Two numbers, two names, never one
number pretending to be both.

- ⚠ **Presence uses expiring sorted sets, not HyperLogLog.** An HLL cannot remove members, so
  it can only ever answer "how many unique people touched this screening," never "who is in
  the room right now" — the wrong question. Instead: a `ZSET` per screening scored by last
  heartbeat, trimmed on read by a staleness cutoff; ⌘ city counts are aggregated from the
  surviving members after trimming — never a second counter, which drifts the moment a session
  expires.
  Cumulative attendance is computed once at `ENDED` from ★ **tickets whose status is `admitted`
  or `used`** — people who actually came, not everyone who ever held a ticket.
- **SSE/poll fallback** (`GET /v1/screenings/:id/state`) so a blocked WebSocket never prevents
  someone from watching the film. Degradation rule: **the film always wins** — presence, chat
  and Q&A may all fail without stopping playback.
- ⚠ **Post-show host video is not served by the static pipeline.** MediaConvert → S3 →
  CloudFront packages files; it cannot originate a live stream, and the first draft glossed
  over that. ★ **Committed for premiere #1: an embedded third-party stream** (YouTube Live,
  Zoom webinar, Riverside) framed inside the post-show room — cheap, and the host already knows
  the tool. Text questions and upvotes are ours; the video is theirs. Two alternatives remain
  documented for later, neither of them live options today: a pre-recorded segment appended to
  the presentation timeline, and real live ingest via **AWS IVS** or **LiveKit** (the right
  long-term answer, and the only one needing new infrastructure). The recorded variant is
  explicitly *not* chosen, because appending a
  recorded Q&A to the presentation timeline contradicts `POSTSHOW` refusing playback grants —
  if we ever take (a), the presentation timeline and the phase gate must both be extended to
  cover it. That is a real change, not a configuration switch.
- ⚠ **BullMQ does not mutate screening phase.** Screening state is derived from server time
  (§I); jobs only *observe* it to emit notifications, snapshots and reports. A job that wrote
  a phase column would reintroduce exactly the desynchronization this design exists to prevent.

## D.9 Security summary

Authentication (session), entitlement (ticket), state gate (server clock), territory (IP),
session (one lease per ticket), grant (short-lived JWT), license (proxy-minted), output
(HDCP), watermark. Full model in §J.

## D.10 Deployment & observability

- **AWS.** API on ECS Fargate behind an ALB; RDS Postgres (Multi-AZ); ElastiCache Redis;
  CloudFront + S3; Secrets Manager (**no secrets in the repo, ever**); frontends on Vercel or
  CloudFront+S3.
- **Terraform** in `infra/` — the environment must be reproducible from source, unlike v1.
- **GitHub Actions**: typecheck → lint → unit → integration (testcontainers Postgres/Redis) →
  e2e (Playwright) → deploy.
- **Sentry** (both planes), **OpenTelemetry** traces, structured JSON logs with
  `screening_id` on every request.
- **Screening SLOs**: entry success rate, time-to-first-frame at T+0, drift p95, license
  failure rate, WS connect rate. A **live screening dashboard** is an operational requirement,
  not a nice-to-have — a premiere is a live event with no second take.

---

---

# F. Proposed Repository Structure

Single monorepo — **pnpm workspaces + Turborepo**. The two legacy repos are archived
read-only as product documentation.

```
vtheatre/
├── apps/
│   ├── api/                    NestJS + Fastify
│   │   └── src/modules/{identity,catalog,exhibitor,screening,
│   │                     ticketing,payments,playback,live,
│   │                     analytics,notifications}/
│   ├── web/                    Next.js — consumer + auditorium
│   └── operator/              ⚠ Next.js — operator console (the self-service
│                                 exhibitor product is Phase 2; see §K)
├── packages/
│   ├── domain/                 ★ screening clock, state machine, position math
│   │                             — pure, isomorphic, exhaustively unit-tested
│   ├── contracts/              zod schemas + generated OpenAPI types
│   ├── ui/                     design system (house tokens, auditorium primitives)
│   └── config/                 eslint / tsconfig / tailwind presets
├── infra/
│   ├── terraform/{modules,envs/{staging,prod}}/
│   └── docker/
└── docs/
    ├── adr/                    architecture decision records
    ├── runbook-screening.md    ★ live-show operations
    └── legacy-audit.md         this document's §A, preserved
```

Each API module owns its tables and exposes a module interface; cross-module reads go through
that interface, never a foreign repository. That discipline is what makes later extraction
cheap and what keeps us from needing microservices now.

---

---

# J. Security / DRM Model

⛬ **Nine complementary controls** — a playback-authorization and content-protection chain.
Revision 2 called them "nine layers, each independently sufficient to deny," which does not
survive scrutiny and would not survive a distributor's security review: identity alone does not
deny playback, capability reporting is explicitly *not* a security boundary (§D.7), a watermark
deters and traces rather than denies, and HDCP protects an output path without establishing
entitlement. ✦ Some controls **authorize or deny** access — identity, entitlement, phase gate, territory,
concurrency, operational state and licence policy. Others **constrain output, establish
compatibility, detect abuse, or provide attribution**. Counting them adds nothing. The architecture is strong enough not to need
overselling.

```mermaid
sequenceDiagram
  participant C as Client
  participant API
  participant R as Redis
  participant D as DRM vendor
  participant CDN as CloudFront
  C->>API: POST /tickets/:id/playback-sessions
  API->>API: 1 session valid?
  API->>API: 2 ticket ADMITTED for this screening?
  API->>API: 3 phase ∈ {DOORS_OPEN, HOUSE_CLOSING, PRESHOW, FEATURE, CREDITS}<br/>and operationalStatus ∈ {HEALTHY, DEGRADED}?
  API->>API: 4 IP country ∈ screening.territories?
  API->>API: 5 client capability ≥ drm_policy tier?
  API->>PG: 6 ONE TX — lock ticket, supersede incumbent, insert session
  PG-->>API: new playback_session id (the invariant lives here)
  API->>R: cache active session id (fast path only)
  API-->>C: playbackToken JWT (sid, cid, client_instance_id; lifetime per spike B2)<br/>+ signed CF cookies + positionMs + serverTime
  C->>CDN: manifest + segments (cookie-authorized)
  C->>API: POST /drm/license/widevine {playbackToken, challenge}
  API->>API: 7 verify JWT sig + exp + binding, session live
  API->>D: mint license (expiresAt = min(now + policyLicenseTtl,<br/>featurePlaybackEndsAt + grace))  ⁂ instant, not duration
  D-->>API: license
  API-->>C: license
  loop every 10s
    C->>API: heartbeat
    API-->>C: {positionMs, serverTime, state, ok}
  end
```

| Layer | Mechanism | Fixes legacy |
|---|---|---|
| **1 Identity** | HttpOnly session cookie, rotating, SameSite=Lax | replaces `AsyncStorage` username string |
| **2 Entitlement** | Ticket row `admitted` for *this* screening | S4, S5 |
| **3 Phase gate** ⛬ | Derived phase **∈ {`DOORS_OPEN`, `HOUSE_CLOSING`, `PRESHOW`, `FEATURE`, `CREDITS`}** *and* `operationalStatus ∈ {HEALTHY, DEGRADED}`. Revision 2 listed only `{PRESHOW, FEATURE, CREDITS}` — which would have refused the doors-open warm-up that §C.2's autoplay design now depends on. ★ **This is `canStartPlayback()` (§I.1b) — set membership, never an ordinal comparison. Defined once in `packages/domain`; the API, the operator console and the tests all call it.** | device-clock spoofing |
| **4 Territory** | MaxMind IP → country, at grant **and** every heartbeat | absent in v1 |
| **5 Capability** ⚠ | Client key-system report — **UX gating only, not a security control** (§D.7). Real enforcement is EME robustness constraints + vendor license policy + rendition restriction. | v1 shipped `drmEnabled=0` completely unprotected |
| **6 Concurrency** ⚠ | One atomic Postgres transaction (below); Redis only accelerates. Newest session supersedes; leases expire on TTL. | v1's crash-locks-you-out bug |
| **7 Playback grant** | JWT bound to `sid` + `cid` + ⛬ `client_instance_id`. ◆ **Lifetime and reusability are a spike output, not an assumption** — see below. | — |
| **8 License proxy** | **All license requests traverse our API**, validated before vendor mint; ⁂ `expiresAt = min(now + policyLicenseTtl, featurePlaybackEndsAt + grace)` — an instant, never a duration compared against one | **S2 — the critical fix** |
| **9 Output + watermark** | HDCP per policy tier; MVP session-visible watermark (short opaque user token, drifting, low opacity); forensic A/B watermarking at Tier 3 | v1 had none |

### ◆ Do not commit to a single-use licence token yet

Revision 3 specified a 120-second, single-use `jti`. EME does not guarantee exactly one licence
request per presentation — renewals, key rotation and multi-key content can all produce
further requests mid-film, and a single-use token would reject legitimate ones **during the
feature**, which is the worst possible place to fail. Three viable shapes, to be chosen from
what spike B2 actually observes across Widevine, PlayReady and FairPlay:

| Option | Shape |
|---|---|
| **a** | Short-lived token, **reusable while the playback session is live** — replay bounded by the session, not the token |
| **b** | A fresh licence token returned on **every heartbeat** — narrow window, no extra round trip |
| **c** | A dedicated mint endpoint called **per licence transaction** |

Preference is **(b)** if the observed licence cadence permits, since the heartbeat already
exists and already proves the session is alive. Decide with evidence, not in advance.

### ◆ CDN cookie topology

Signed cookies only work if the API and the CDN share a cookie scope, and **the API cannot set
cookies for a `*.cloudfront.net` hostname it does not control**. Therefore:

| | |
|---|---|
| CDN hostname | `media.vtheatre.app` — a CloudFront **alternate domain name** with our ACM certificate |
| Cookie domain | `.vtheatre.app`, path `/presentations/` |
| Flags | `Secure`, `HttpOnly`, `SameSite=Lax` |
| Player | Shaka configured to send credentials on manifest **and** segment requests |
| CORS | CloudFront returns `Access-Control-Allow-Origin: https://vtheatre.app` and `Access-Control-Allow-Credentials: true`; `Origin` forwarded and part of the cache key |

### ⚠ Session concurrency — one source of truth

The first draft had two mechanisms that cannot coexist: a partial unique index permitting one
open session per ticket, *and* a Redis lease where a newer session supersedes an older one.
The second session's `INSERT` fails while the first row still satisfies the index. Corrected
to a single atomic flow, with **Postgres holding the invariant and Redis only accelerating
enforcement**:

```sql
BEGIN;
  SELECT * FROM tickets WHERE id = $1 FOR UPDATE;            -- 1. serialize per ticket

  UPDATE playback_sessions                                    -- 2. supersede the incumbent
     SET ended_at = now(), end_reason = 'superseded'
   WHERE ticket_id = $1 AND ended_at IS NULL;

  INSERT INTO playback_sessions (...) RETURNING id;           -- 3. index is now satisfiable
COMMIT;                                                       -- 4. durable
-- 5. publish the new active session id to Redis (fast path)
-- 6. every heartbeat and every license request must match it
```

A heartbeat or license request whose `sessionId` is not the current one is refused
immediately — that is how the displaced device learns it lost the seat, within one heartbeat.
Redis is a cache of step 5; if it is empty or stale, the check falls back to Postgres and the
system is slower but never wrong. Sessions with no heartbeat for 90s are closed as `timeout`
by a sweeper, which is what fixes v1's permanent lockout.

### ◆ J.2 · Operator authentication and audit

The §H operator endpoints can change an attendee's email, release their session, refund their
money and end a screening for the whole house. Revision 3 specified them without specifying
how they are protected — a gap, given that a compromised operator account is strictly worse
than a compromised attendee account.

| Control | Requirement |
|---|---|
| Authentication | **Passkey (WebAuthn) or TOTP MFA required.** No magic-link-only path into the operator console. ⁂ **Implementation: a managed operator IdP** (see below) — `sessions` and `platform_roles` alone do not implement MFA, and Revision 7 stated the requirement without choosing a mechanism. |
| Session separation | Operator sessions are a **distinct cookie, distinct scope and distinct lifetime** from attendee sessions. Holding an attendee session never confers operator access. |
| Authorization | RBAC: `support` (lookup, resend, release session) < `operator` (+ refund, hold) < `admin` (+ abort, publish, pricing). Least privilege by default. |
| Request integrity | Origin/CSRF checks on every mutating call; operator console served from a separate origin. |
| Reauthentication | Step-up auth for **refunds, email changes, and abort** — the three that are irreversible or move money. |
| Audit | Immutable append-only log: actor, action, target, **reason**, before/after values, timestamp, IP. Written in the same transaction as the change. |
| Credential storage | ⁂ `sessions` stores a **hash of the opaque session credential**, never the bearer value — a leaked database dump must not be a set of live sessions. |
| Audit immutability | ⁂ "Append-only" enforced by the database, not by convention: `REVOKE UPDATE, DELETE ON operator_audit_events` from the application role, plus a trigger that raises on either. A log the app can rewrite is not an audit log. |
| Token hygiene | ★ **Two categories, not one.** *Magic links and ticket-claim links* are **single-use**: stateful `auth_challenges` rows, consumed atomically, short-TTL, rate-limited per address. *Order-status credentials* are **reusable by design** — the success page polls them — so they are instead read-only, order-scoped, short-lived, rate-limited, and ⁂ invalidated a **short interval after** terminal settlement — not at the instant of it, since the browser still has to observe the result and reveal the ticket. Revision 6 called them all single-use, which contradicted the polling flow it also specified. |

### ⁂ Operator identity — buy it, don't build it

The requirements above need WebAuthn credential storage, authentication challenges, TOTP
factors, recovery codes, and step-up reauthentication evidence. Two options:

| | |
|---|---|
| **Managed operator IdP** *(recommended)* | WorkOS / Auth0 / Clerk or equivalent, providing MFA and step-up out of the box. `platform_roles` stays ours; authentication is theirs. |
| First-party | Our own tables and endpoints for credentials, challenges, factors, recovery and reauth evidence. |

**Recommendation: managed, decided before M7.** Building first-party WebAuthn *and* TOTP *and*
recovery for a handful of staff accounts is weeks of security-sensitive work that does nothing
to make the premiere better, and getting it subtly wrong is worse than not having it. Attendee
auth stays first-party — magic links and claim links are simple and are the product surface;
operator auth is where the blast radius is.

**Additional standing requirements:** all secrets in AWS Secrets Manager, injected at runtime,
**never in the repo**; the CloudFront key pair, PallyCon keys and Stripe keys from v1 must be
**rotated immediately** (S6/S7) regardless of rebuild timing; every grant, license mint,
territory denial and tamper event is written to `playback_event` for rights-holder audit —
which is precisely the evidence a distributor will ask to see.

**Honest limits, stated up front for distributor conversations:** browser playback cannot
prevent an external camera, and screen-capture blocking on the web is weaker than on native.
That is why watermarking is in the MVP, why HDCP is policy-driven, and why **native TV clients
come before native mobile** — TV is where Tier 2/3 becomes achievable.

---
