# vTheatre 2.0 — Roadmap & First Sprint

> **Status: Architecture approved.** M−1, containment, and technical validation are
> authorized. Commerce/media production implementation remains gated on the M−1 gate and the
> spike outcomes. See [`roadmap.md`](./roadmap.md).

> Part of the vTheatre 2.0 document set: [product-spec](./product-spec.md) ·
> [architecture](./architecture.md) · [data-and-api](./data-and-api.md) ·
> [roadmap](./roadmap.md) · [legacy-audit](./legacy-audit.md) ·
> [runbook-screening](./runbook-screening.md) · [ADRs](./adr/)

# K. Implementation Phases

## ⚠ K.0 · M−1 — The commit gate (before any milestone code)

The first draft deferred the launch partner to a question gating M8 — i.e. we would have built
self-service ingestion, a full exhibitor product, rights modelling, payouts, chat and Q&A
before discovering whether a filmmaker can bring an audience. That is backwards. **The one
thing this product must prove is that a filmmaker brings an audience and the night feels
magical.** Everything else is in service of that.

This gate is **not engineering work** and runs *in parallel* with Tracks A and B of the sprint
(§L). ⛬ **M3 and M4 do not start until it closes** — commerce and media are precisely the
work that gets built wrong without a real film, a real price and a real date. M0–M2 and the
spikes proceed regardless, because a working event link and a validated DRM path both make the
partner conversation *better*.

⛬ **This should start to feel uncomfortable, and that discomfort is the signal.** Once the
event link, the prototype and the spike results exist, there is nothing further worth building
against a hypothetical film. If the gate has not closed by then, the correct response is to
push harder on Track C — not to keep laying infrastructure.

| Must be answered | Gates |
|---|---|
| **Launch partner, film, and a real date on the calendar** | ◆ M3–M8 |
| Runtime, aspect, audio config, caption availability, master format | M4 |
| Territory and price | M3 |
| ✧ Q&A **provider and host logistics** — the format is settled (embedded third-party video, §D.8); the gate needs *which* provider, who hosts, and live vs scheduled | M8 |
| **Merchant of record; who bears disputes and refunds; tax posture; transfer-at-purchase vs transfer-after-show; partial-refund policy** | M3 |
| **DRM vendor** — stay with PallyCon or move | M4, M5 — *decide before porting the Java token builder, not after* |
| Expected audience size (hundreds vs thousands) | load target |

**Also produced at this gate, in parallel:** a high-fidelity clickable prototype of the
auditorium arc for partner outreach — the thing you show a filmmaker to get a yes, long
before the platform can run.

## K.1 · Milestones

Each is independently demonstrable and hands back cleanly. ⚠ Scope is now **one
operator-assisted event**, not a self-service platform.

| # | Milestone | Depends on | Acceptance criteria |
|---|---|---|---|
| **M0** | **Foundation & secret rotation** | — | Monorepo builds; Postgres + Redis via Docker; Drizzle migrations run; CI green; staging provisioned from Terraform; **all v1 secrets rotated and the old CloudFront key pair revoked**. |
| **M1** | **Domain core** | M0 | `packages/domain` implements the clock, the phase machine (incl. `HOUSE_CLOSING`), position math, ✧ **and the four canonical policies of §I.1b (`isSalesWindowOpen`, `canCheckIn`, `canStartPlayback`, `canRenewLicense`) each with a full phase × operationalStatus boundary matrix**, I/O-free. **Tests: late entry at +14m; every phase boundary; DST crossings; a feature spanning midnight UTC; ◆ the timeline identity `feature_start_offset_ms === doors_open_offset_s × 1000` and a rejected publish when the countdown + pre-show exceed the doors window; and — separately, with simulated latency and asymmetry — the NTP offset calculation and monotonic-anchor behaviour under an injected wall-clock jump.** |
| **M2** | **Identity + the event funnel** ⚠ | M1 | Magic-link auth; **the public event link** (`/s/:slug`) ★ renders server-side with correct OG tags, trailer, press quotes and the **promotional `display_timezone`** (viewer-local is added after hydration, §C.2). A catalogue home exists but is thin — *the shared premiere link is the product surface, not a homepage*. |
| **M3** | **Ticketing & commerce** | M2, gate | Stripe Checkout end to end in test mode; **price cannot be influenced by the client**; ★ reservation and session share one absolute expiry; guest checkout → claim link → session; **success page polls settlement and never trusts the redirect**; partial refund recorded; oversell attempt refunds and notifies. |
| **M4** | **Presentation pipeline** ⚠ | M0, gate | **Operator-assisted** ingest (a script + an operator, not a self-service uploader): master → single continuous presentation (lead-in + pre-show + feature) → CMAF DASH+HLS with SPEKE keys → CloudFront. Captions present. Tier-1 protected playback verified in Chrome, Safari, Edge, Firefox. |
| **M5** | **Playback authorization** | M3, M4 | ★ Grant enforces the authorization and content-protection chain; license proxy refuses an invalid token; **a second session supersedes the first within one heartbeat** via the atomic flow; a crashed session auto-expires and re-entry succeeds (v1's lockout bug, proven fixed); territory denial verified. |
| **M6** | **The auditorium** | M5 | Full run-through: doors → house closing → pre-show → feature → credits → post-show → ended. **Late entry at T+14m lands within ±1s.** **Pre-show → feature crosses T+0 with no reload and no audible gap.** 5s drift self-corrects. **±10 min of client clock skew changes nothing** *(applied after sync, not before)*. **Autoplay verified in Chrome and Safari including the rejected-`play()` path.** **Accessibility audit passes WCAG 2.2 AA; captions and keyboard operation work.** |
| **M7** | **Operator console + support** ⛬ | M4, M6 | *Replaces the self-service exhibitor dashboard.* An operator can create the film and screening, attach the presentation, set price/capacity/territories, publish, watch sales and check-ins, and monitor the live screening. ⛬ **Plus §I.3 support tooling** — attendee lookup by email/code showing payment, ticket, client, DRM, session and error state, with resend / change-email / release-session / refund actions — and ⛬ **the §I.2 operator controls**: curtain hold and abort, each requiring a logged reason. ⌘ **Managed-IdP MFA and step-up reauthentication enforced for refunds, email changes and abort.** |
| **M8** | **Show readiness** | M6, M7 | Presence at doors with the k-anonymity floor and curated house messages ⛬ (*no attendee chat*); ✧ **Q&A via the embedded third-party provider chosen at M−1** — and **the embed, the pre-show and any trailer must meet §C.4** (captions, keyboard operation) or they do not ship — text questions and voting are ours, video is embedded; email lifecycle (confirmation, 24h, 1h, doors-open); load test at **the gate's audience number ×3** concurrent at T+0; `runbook-screening.md` written **and rehearsed end to end, including a deliberate abort drill**. |
| **🎬** | **Milestone 1** | M8 | ⛬ **A real filmmaker successfully sells tickets to and operates a real scheduled virtual premiere on vTheatre, meeting the pre-agreed attendance and reliability targets below.** |

## ⛬ K.2 · Defining success before the night, not after

"Sells out" is the wrong bar — it is meaningless if capacity is uncapped and trivially gamed if
capacity is set to 40. Agree these targets **with the launch partner at M−1**, instrument them
from M3 onward, and publish the result. They are also the first evidence a distributor will
ever ask to see.

| Metric | Why it matters |
|---|---|
| Ticket-page → purchase conversion | Whether a shared premiere link actually sells |
| Paid attendees | The commercial fact |
| Check-in rate (tickets → admitted) | Whether people *show up* to an appointment — the core behavioural bet |
| Playback-start success rate | Did everyone who came get in |
| **T+0 start reliability** | The one moment with no second take |
| p95 drift | Whether the audience genuinely watched together |
| Completion rate | Whether the format holds attention without controls |
| Q&A retention (stayed past credits) | Whether the *event* worked, not just the film |
| Refund + support-contact rate | The true operational cost per screening |
| "Would attend another" survey | The only real signal on whether this becomes a habit |

## Scope classification

**MVP (M0–M8) — one operator-assisted premiere:** one invited exhibitor; one film; one
presentation; one Screening; one price; optional capacity; territory allowlist; Stripe
Checkout with ◆ **the Connect topology selected at M−1**; guest checkout with claim links;
email delivery; the
full doors→ended arc; server-authoritative clock, grants, license proxy, single session,
territory, visible watermark; captions and WCAG AA; an **operator console** with ⛬ **support
tooling and an operator hold/abort**; live monitoring.

⚠ **Explicitly cut from MVP by this revision** — each was in the first draft and each is
deferred until one real premiere has succeeded:

| Cut | Replaced in MVP by |
|---|---|
| Self-service exhibitor product (create film → upload → configure → publish) | Operator console; vTheatre staff set the event up *with* the partner |
| Self-service media ingestion | A script plus an operator |
| Full catalogue homepage as the primary surface | The shared **event link**; a thin catalogue exists but isn't the funnel |
| Custom live Q&A video infrastructure | ⁂ An embedded third-party stream (committed, §D.8) |
| Rights-window enforcement, multi-party splits, automated payouts | Schema present, enforcement manual; the exhibitor settles with the rights holder |
| Self-serve Connect onboarding / KYC | Operator-assisted Connect onboarding |
| Multiple screenings, series, encores | One performance |
| ⛬ **Attendee lobby chat** | Presence counts, city list, curated house messages, and the post-show Q&A |
| ⛬ **Follow the exhibitor** | A link to their next screening |
| ⛬ Password / social login | Magic links + claim links |

**Phase 2 — earn it with a second and third event:** self-serve exhibitor signup + Connect
KYC (the M7 dashboard, promoted from "MVP requirement" to what it always was); **native TV
clients with Tier-2 hardware DRM**; series, encores, recurring runs; group purchase, gifting
and transfers (`ticket.recipient_email` + the existing claim flow); promo codes, comps, press
passes, festival bundles; live interactive Q&A video (IVS / LiveKit) with a moderation queue;
delayed-notification payment methods; rights-holder role and multi-party settlement;
⛬ attendee lobby chat with a real moderation toolkit; ⛬ following an exhibitor, with
notification preferences and marketing consent handled properly; push notifications and
calendar integration; refund-policy engine; multi-currency.

**Phase 3 / platform vision:** the rights marketplace (holders list, exhibitors license,
automated splits); native mobile clients; **Tier 3 studio** (forensic watermarking, L1-only,
secure stop, edge geo-fencing); multi-hall venues and festival programming tools; ticket
gifting, memberships, season passes; attention/drop-off analytics; sponsored pre-show slots.

**Scope-creep tripwires** — reject on sight during MVP: any transport control; any
recommendation surface; any "continue watching"; any social feature during the feature; ⚠ any
self-service exhibitor feature; ⚠ any work justified by a hypothetical second exhibitor; any
second exhibitor onboarded before the first premiere succeeds; any microservice.

---

---

# L. First Development Sprint

▣ Two weeks, **four parallel tracks** (A–D; an earlier draft said "three" and then listed
four). The original plan was a single ordered engineering queue, which quietly assumed the only
risk was construction. It isn't: the largest risks are *commercial* (can a filmmaker fill a
room) and *technical-unknown* (does browser DRM behave the way we need at the moment that
matters). Those run alongside the build, not after it.

### ▣ Staffing — state it, because the scope depends on it

As written this sprint contains credential incident response, multi-vendor DRM investigation,
multi-browser media packaging experiments, partner acquisition, commercial and accounting
decisions, monorepo and CI setup, database and API foundations, clock implementation, and a
deployed Next.js experience. **That is a 3–4 person fortnight, not a solo one.** Track B alone
can consume most of two weeks for one engineer.

| Staffing | Two-week commitment |
|---|---|
| **3–4 people** | All of A, B, C, D as written |
| **Solo (assume this unless told otherwise)** | **Track A + Track B + Track C + D1–D6.** D7–D12 become the following sprint. |

The solo cut is deliberate and not a compromise: **a named partner and a proven DRM path are
worth more than a broad scaffold with no film to put in it.** D1–D6 still deliver the clock —
the one component everything else is measured against — and Track C is the only work that can
close the M−1 gate.

### Track A — Containment (day 1, blocks nothing, waits for nothing)

| # | Task | Output |
|---|---|---|
| **A1** | **Rotate every committed credential.** Stripe live + test keys, PallyCon `sitekey`/`accesskey`, CloudFront key pair (create new, update distribution, **revoke `cf-pk.der`**). | Rotation checklist signed off. **Do this first, today, regardless of whether the rebuild proceeds.** |
| **A2** | Audit CloudWatch/Stripe logs for use of the exposed keys; archive both legacy repos read-only. | Exposure assessment; frozen legacy. |

### Track B — De-risking spike (timeboxed 4 days, gates M4/M5 design)

| # | Task | Output |
|---|---|---|
| **B1** | ⚠ **DRM vendor decision first** — PallyCon vs alternatives on price, SPEKE fit, FairPlay support and forensic-watermark roadmap. *Decide before porting the Java token builder.* | `docs/adr/0001-drm-vendor.md`. |
| **B2** | ⚠ **Real vendor test asset, real license flow** — not a stub. Shaka + Widevine/PlayReady/FairPlay CMAF through a minimal proxy, in Chrome, Safari, Edge, Firefox, on macOS and Windows. | `docs/adr/0002-player.md` + the **device/browser compatibility matrix** that §D.7 depends on. |
| **B3** | ⚠ **Prove the T+0 transition.** Package a short continuous presentation (slate + pre-show + feature) and measure the seam; if single-presentation is unworkable, test multi-period and the pre-authorized-switch fallback. | A measured answer to the ±1s criterion **before M6 depends on it**. |
| **B4** | ⚠ **Prove autoplay + drift.** Verify gesture-initiated audible playback and the rejected-`play()` recovery in Chrome and Safari; verify `playbackRate` nudging is inaudible; verify a monotonic-anchored clock survives a wall-clock change mid-session; ◆ **verify `CURTAIN_HELD` → resume** (audio suppressed and restored without `pause()` and without a fresh gesture); ◆ **count and time the licence requests** across all three DRM systems to settle the token shape of §J; ⌘ **measure licence renewal *during* a curtain hold**, and **measure the abort-revocation upper bound** that §J's honest contract has to quote. | Go/no-go on the auditorium's core mechanics. |

### Track C — Commercial validation (runs the whole two weeks, gates everything past M2)

| # | Task | Output |
|---|---|---|
| **C1** | ⚠ Partner outreach: shortlist filmmakers/festivals with a finished film and an audience; secure a **named partner and a date**. | The M−1 gate closed. |
| **C2** | ⚠ High-fidelity clickable prototype of the auditorium arc (doors → countdown → feature → Q&A) for those conversations. | The artifact that gets a yes. |
| **C3** | ⚠ Close the commercial decisions of §K.0 — merchant of record, disputes, tax, transfer timing, refund policy — with an accountant. | M3 unblocked. |

### Track D — Build (the engineering queue, in order)

| # | Task | Output |
|---|---|---|
| **D1** | Scaffold monorepo: pnpm + Turborepo, `apps/{api,web,operator}` ⚠, `packages/{domain,contracts,ui,config}`. | `pnpm build` green from a clean clone. |
| **D2** | `docker-compose` (Postgres 16, Redis 7); Drizzle; `pnpm db:migrate` + `db:seed`. | Local stack in one command. |
| **D3** | GitHub Actions: typecheck → lint → test → build on PR; branch protection. | CI green. |
| **D4** | **`packages/domain/src/screening-clock.ts`** — `derivePhase()`, `presentationPositionMs()`, `nextTransition()`, ✧ **plus `policies.ts` with the four §I.1b functions**. Pure; **zero I/O and zero `Date.now()`**. | Typed module. |
| **D5** | **Tests for D4** — table-driven across all phases; exact boundaries at T−doors, T−feature_start, T−preshow, T+0, T+credits, T+feature_end, T+postshow_end; late entry at +1s/+14m/+119m; DST; midnight-UTC crossing. | **≥95% coverage. The most important test suite in the product.** |
| **D6** | ◆ **`packages/domain/src/clock-sync.ts`** — **NTP four-timestamp offset**, monotonic anchor, outlier rejection, resample triggers. Tested **separately** with simulated latency, asymmetry, and an injected wall-clock jump. | ✦ The §D.5 guarantee, proven: **400 ms symmetric** latency produces no systematic offset bias; **200 ms out / 50 ms back** produces bounded, measured error; server processing time is excluded from RTT. |
| **D7** | Drizzle schema + first migration: `users`, `exhibitors`, `auditoriums`, `films`, `film_assets`, `presentations`, ◆ `presentation_sources`, `screenings`, `drm_policies`, `capacity_reservations`, `orders`, ◆ `payment_events`, `tickets`, `refunds`, ✧ `disputes`, `outbox`, `auth_challenges`, `sessions`, `order_status_tokens`, `platform_roles`, `operator_identities`, `operator_audit_events`, ⌘ `ledger_entries`, `caption_waivers`, `screening_programs`, `playback_sessions`. Include the partial unique indexes of §G. | Migration applies and rolls back cleanly. |
| **D8** | NestJS + Fastify bootstrap: modules, Zod pipe, error filter, structured logging with `screening_id`, `/health`. | API boots locally. |
| **D9** | ⌘ `GET /v1/time` returning **`serverReceivedAtEpochMs` / `serverSentAtEpochMs`**, uncached, uncompressed. | ✦ Offset verified within tolerance under **controlled symmetric** latency; asymmetric error **measured and surfaced**, not assumed away — a hard <100 ms guarantee is not achievable on an arbitrary route with unknown path asymmetry. |
| **D10** | `GET /v1/screenings/:slug` + a thin `GET /v1/screenings`. | Integration tests (testcontainers) assert bucketing for `America/Chicago`, `Europe/London`, `Asia/Tokyo`. |
| **D11** | ✦ Seed: one exhibitor, one auditorium, one film, **one screening + one presentation** (they are 1:1 — three screenings cannot share one presentation), one Tier-1 policy. Time-bucketing fixtures build **three screening/presentation pairs** in the test suite, not in the showcase seed. | A demoable event. |
| **D12** | ⚠ `apps/web`: Next.js + Tailwind + house tokens; **the event link page** (`/s/:slug`) ★ server-rendered with OG tags, trailer and **promotional `display_timezone`**; viewer-local enrichment after hydration. | Deployed to staging; a shared link previews correctly in iMessage/Slack/X. |

**Sprint exit criteria** (solo scope): every legacy credential rotated; the DRM vendor chosen
and the player validated against a **real** licence flow in four browsers; the T+0 seam,
autoplay, curtain-hold/resume and monotonic-clock behaviour all measured rather than assumed;
the domain clock implemented and exhaustively tested; and **a named launch partner with a date
on the calendar.** ▣ At full staffing, add the deployed event link on staging.

---

---

# Unresolved questions

⚠ Most of the first draft's open questions were promoted into the **M−1 commit gate** (§K.0),
because deferring them was the plan's central error — the launch partner in particular had
been left to gate M8. What remains genuinely open:

1. **Cutoff defaults** (gates M6). ◆ Now two questions, not one (§C.2): is `sales_close` at
   T+20m right, and should `admission_close` really stay unset — i.e. may someone who bought at
   T+15 walk in at T+80 for the last ten minutes?
2. **Platform fee** (gates M3). What percentage, flat or negotiated per exhibitor? Determines
   whether `revenue_splits` needs an operator UI in MVP or stays a seeded row.
3. **Caption mandate** (gates M4). §C.4 blocks publishing without captions or a recorded
   waiver. Confirm — it is a real constraint on a partner arriving with an uncaptioned master,
   and the honest alternatives are "we caption it for them" or "they don't launch on time".
4. **Late-entry watermark identity** (gates M6). The session watermark shows an opaque token.
   Should the operator console be able to resolve it to a person, and under what policy? This
   is the difference between a deterrent and an evidence trail, and it has privacy weight.
5. **The refund policy for an `ABORTED` screening.** ⛬ The *mechanism* is now specified
   (§I.2) — what remains is the policy. If the feature dies at T+40, is that an automatic full
   refund, a pro-rata refund, a credit toward a re-run, or an operator decision? Must be
   answered **before** the first premiere, and stated on the ticket.
6. ✧ **How long may an operator hold before we escalate?** A held curtain at T+3 is
   recoverable; at T+35 most of the audience is gone. A hold passing **10 minutes** raises a
   **critical alert demanding explicit reaffirm-or-abort** — it must not auto-abort, because
   `ABORTED` is operator-only and never automatic, and a machine should not be able to end
   someone's premiere on a timer.

---
