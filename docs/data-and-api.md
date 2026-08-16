# vTheatre 2.0 — Data Model & API Contract

> **Status: Architecture approved.** M−1, containment, and technical validation are
> authorized. Commerce/media production implementation remains gated on the M−1 gate and the
> spike outcomes. See [`roadmap.md`](./roadmap.md).

> Part of the vTheatre 2.0 document set: [product-spec](./product-spec.md) ·
> [architecture](./architecture.md) · [data-and-api](./data-and-api.md) ·
> [roadmap](./roadmap.md) · [legacy-audit](./legacy-audit.md) ·
> [runbook-screening](./runbook-screening.md) · [ADRs](./adr/)

# G. Data Model

Postgres. `snake_case`, UUIDv7 primary keys, `timestamptz` everywhere, money as integer minor
units + ISO currency.

⚠ **All table names are plural.** `user` and `order` are reserved words in Postgres; quoting
them forever is avoidable friction, and mixing singular and plural is worse than either.

| Entity | Key fields |
|---|---|
| **users** | `id`, `email` (citext unique), `display_name`, `home_timezone`, `country`, `email_verified_at`, `provisional bool` ⚠ (created by guest checkout, promoted on claim), `created_at` — ⛬ **no `password_hash`**: MVP auth is magic links + claim links + an HttpOnly session. Passwords/passkeys/social arrive later as a deliberate decision, not as an unused column. |
| **exhibitors** ◆ | `id`, `slug` (unique), `name`, `kind` (`filmmaker\|festival\|distributor\|theatre\|university\|creator\|critic`), `logo_url`, `bio`, `stripe_account_id`, `payout_status`, `verified_at` |
| **exhibitor_members** ◆ | `exhibitor_id`, `user_id`, `role` (`owner\|programmer\|operator\|viewer`) |
| **rights_holders** ◆ | `id`, `name`, `contact_email`, `stripe_account_id?` |
| **films** ◆ | `id`, `rights_holder_id?`, ✧ **`slug` UNIQUE**, ⌘ `press_quotes jsonb` *(quote, source, url — promised by the event page, previously homeless)*, `title`, `synopsis`, `runtime_ms`, `year`, `rating`, `genres[]`, `cast_credits jsonb`, `key_art_url`, `original_language`, `subtitle_languages[]` |
| **film_assets** | ⚠ *Source material only* — `id`, `film_id`, `kind` (`feature\|preshow\|slate\|trailer\|postshow\|caption\|audio_description`), `mezzanine_s3_key`, `duration_ms`, `language?`, `status` (`uploading\|ready\|failed`). Packaged output lives on `presentations`. |
| **rights_windows** ◆ | `id`, `film_id`, `rights_holder_id`, `exhibitor_id`, `territories[]`, `starts_at`, `ends_at`, `max_screenings?`, `max_admissions?`, `exclusive bool` |
| **auditoriums** | `id`, `exhibitor_id`, `name`, `branding jsonb`, `default_capacity?` |
| **caption_waivers** ✧ | `id`, `film_id`, `granted_by_user_id`, `reason`, `granted_at` — *§C.4 blocks publishing without captions **or a recorded waiver**; the waiver had no table to live in* |
| **screening_programs** ✧ | `screening_id`, `postshow_embed_provider`, `postshow_embed_url`, `guests jsonb` *(name, role, bio)* — *the event page promises "Q&A with named guests" and the post-show room needs an embed to render; neither had anywhere to be stored* |
| **drm_policies** | `id`, `name`, `tier` (0–3), `require_hdcp bool`, `min_widevine_level`, `max_height`, `allow_software_fallback bool`, `watermark_mode` (`none\|session_visible\|forensic`), `license_ttl_s` |
| **presentations** ◆ | `id`, **`screening_id` UNIQUE NOT NULL**, `manifest_dash`, `manifest_hls`, `drm_content_key_id`, `doors_segment_duration_ms`, `house_closing_duration_ms`, `preshow_duration_ms`, **`feature_start_offset_ms`**, `feature_duration_ms`, ✧ `credits_start_from_feature_ms` **(required)** *(feature-relative — named explicitly so nobody adds `feature_start_offset_ms` to it twice)*, `caption_waiver_id?`, `presentation_duration_ms`, `caption_tracks jsonb`, `audio_tracks jsonb`, `frozen_at?`, `status` (`packaging\|ready\|failed`) — *an **immutable performance timeline owned by one Screening**, beginning at doors open (§D.4). Frozen at publish.* ◆ **`screenings.presentation_id` is removed** — Revision 3 carried both sides of a 1:1 and created a circular FK. The Presentation points at the Screening, because a draft Screening exists before packaging begins while a Presentation cannot exist without its Screening. |
| **presentation_sources** ◆ | `presentation_id`, `film_asset_id`, `sequence`, ⌘ `role` (`ambience\|countdown\|preshow\|feature`) *(no `postshow` — the committed post-show video is external, §D.8)*, `source_in_ms`, `source_out_ms` — *without this the packaged performance cannot be reproduced or audited from the database, only from whatever the operator happened to run* |
| **screenings** | `id`, `exhibitor_id`, `auditorium_id`, `film_id`, `rights_window_id?`, `drm_policy_id`, **`starts_at timestamptz`** (feature T+0), `display_timezone?`, `doors_open_offset_s` (1800), `postshow_duration_s` (1800), ◆ **`sales_close_offset_s?`** (1200), ◆ **`admission_close_offset_s?`**, `capacity?`, `price_minor`, `currency`, `territories[]`, ✧ `derived_health`, `operator_override?`, `operator_override_reason?`, `status` (`draft\|published\|canceled`), `published_at`, ⁂ **`slug` UNIQUE** — ◆ *no `presentation_id`; phase durations live on the presentation, so timeline and media cannot disagree* |
| **capacity_reservations** ⚠ | `id`, `screening_id`, `order_id`, `expires_at` (= Checkout `expires_at`), `released_at?`, `created_at` |
| **orders** | `id`, `user_id`, `screening_id`, `email` ⚠, `subtotal_minor`, `fee_minor`, `total_minor`, `currency`, `status` (▣ **`creating_checkout`**`\|pending\|paid\|failed\|expired\|canceled`), `rail`, ★ `checkout_session_id?`, `payment_intent_id?`, `charge_id?`, ⁂ `paid_amount_minor?`, `provider_currency?`, `session_expired_at?`, `settled_at?`, `reconciled_at?`, `checkout_url?`, ✦ **`idempotency_key` UNIQUE**, `created_at`, `paid_at` — ⚠ **`quantity` removed**; MVP is one ticket per order. ▣ `creating_checkout` was used by the §D.6 saga but missing from the enum. |
| **tickets** | `id`, ⁂ **`order_id` UNIQUE** *(one ticket per order in MVP)*, `screening_id`, `user_id`, `confirmation_code` (7 chars, unique — *revives `TicketConstants.CODE_LENGTH`*), `status`, ✧ *(no `claim_token_hash` — `auth_challenges` owns it)*, `claimed_at?`, `admitted_at?`, `first_position_ms?` (late-entry offset — the analytic that proves the mechanic), `issued_at`. ▣ **Status lifecycle:** `issued` → `admitted` (check-in) → `used` (set at `ENDED`, for every ticket that was admitted); `revoked` on full refund or cancellation; `void` only for an order that never completed. **`issued`, `admitted` and `used` bear inventory; `revoked` and `void` do not.** |
| **payment_events** ◆ | `stripe_event_id` **PK**, `type`, `received_at`, ▣ `processed_at?`, `payload jsonb` — *the webhook dedup guard of §D.6. Inserted **inside** the settlement transaction so a crash mid-settlement rolls the guard back too and Stripe's retry can finish the job.* |
| **refunds** ⁂ | `id`, `order_id`, `amount_minor`, `reason` (`buyer_request\|screening_canceled\|oversell\|operator`), **`rail_ref` UNIQUE**, **`status`** (`pending\|succeeded\|failed\|canceled`), `created_at`, `updated_at` — ⌘ *only `succeeded` counts toward `refunded_total`. A `pending` refund never revokes, so a `failed` one needs no compensating action — the ticket simply stayed inventory-bearing throughout. **`revokes_ticket` is dropped**: revocation is derived from the aggregate successful-refund total, never asserted by a single row.* |
| **disputes** ★ | `id`, `order_id`, **`rail_ref` UNIQUE**, `amount_minor`, `status`, `opened_at` |
| **outbox** ✧ | `id`, `kind`, **`dedupe_key` UNIQUE** (e.g. `ticket-confirmation:{ticketId}`), `payload jsonb`, `created_at`, `dispatched_at?`, `attempts` — *committed in the settlement transaction so a paid ticket can never end up with no confirmation. Delivery is **at-least-once**: the relay can send and then crash before stamping `dispatched_at`. `dedupe_key` plus provider-side idempotency is what prevents a duplicate actually reaching the inbox.* |
| **ledger_entries** ⁂ | `id`, `screening_id`, `order_id?`, `party_type`, `party_id?`, `direction` (`credit\|debit`), `amount_minor`, `currency`, `kind` (`sale\|platform_fee\|refund\|chargeback\|payout`), `provider`, `source_type`, `source_id`, ⌘ **UNIQUE `(provider, source_type, source_id, kind, direction, party_type, party_id) NULLS NOT DISTINCT`** — *Postgres treats NULLs as distinct by default, so a nullable `party_id` would let duplicates straight through the constraint meant to stop them; `direction` is included because one source can legitimately produce both a debit and a credit*, `occurred_at` — *the screening report reconciles against Stripe from this table* |
| **revenue_splits** | `id`, `screening_id`, `party_type` (`platform\|exhibitor\|rights_holder`), `party_id`, `basis` (`percent\|flat`), `value`, `sequence` |
| **payouts** | `id`, `screening_id`, `party_id`, `amount_minor`, `currency`, `status`, `rail_ref`, `settled_at` |
| **playback_sessions** | `id`, `ticket_id`, `screening_id`, **`client_instance_id`** ⛬, `user_agent`, `ip_country`, `started_at`, `last_heartbeat_at`, `ended_at?`, `end_reason?` (`completed\|superseded\|timeout\|revoked\|tamper`) — ⛬ *`client_instance_id` is a **random value generated once per browser install and stored locally**, not a browser fingerprint. It correlates ticket → session → license → watermark, which is all the security model actually needs, without the brittleness and privacy exposure of trying to identify a physical machine. Real device attestation is a Tier-3/native conversation.* |
| **playback_events** | `id`, `session_id`, `at`, `kind` (`grant\|heartbeat\|drift\|rebuffer\|error\|license\|end`), `position_ms`, `drift_ms`, `payload jsonb` — ⚠ see retention below |
| **house_messages** ✦ | `id`, `screening_id`, `author_user_id`, `author_type` (`operator\|exhibitor`), `body`, `created_at` — *posted by an operator in MVP (no exhibitor RBAC exists); attendee chat is Phase 2 (§C.3)* |
| **qa_questions** | `id`, `screening_id`, `user_id`, `body`, `vote_count` (denormalized counter), `status` (`pending\|approved\|answered\|hidden`) |
| **qa_votes** ⚠ | `screening_id`, `question_id`, `user_id`, `created_at` — **unique `(question_id, user_id)`**; an integer column alone cannot stop repeat voting |
| **auth_challenges** ★ | `id`, **`token_hash` UNIQUE**, `user_id?`, `email`, `kind` (`magic_link\|ticket_claim`), **`subject_type`/`subject_id`** (e.g. the ticket being claimed), `expires_at`, `consumed_at?`, `created_ip` — *"single-use" cannot be a property of a signed JWT; it requires state, and this is it.* ★ **`order_status` is NOT a challenge** — see below. `tickets.claim_token_hash` is dropped: this table is the single source of truth, not a competing one. |
| **order_status_tokens** ★ | `token_hash` **PK**, `order_id`, `expires_at`, `invalidated_at?` — *deliberately **reusable**: the success page polls it. Read-only, order-scoped, short-lived, rate-limited. ✧ Invalidated a **short interval after** the order reaches a terminal state, not at the instant it does — the browser still has to observe the result and reveal the ticket.* |
| **operator_identities** ⌘ | `provider`, `subject`, `user_id`, **UNIQUE `(provider, subject)`** — *privileged identities are mapped by the IdP's stable subject, **never by email**; an email is reassignable and is not an identity* |
| **sessions** ✦ | `id`, ⌘ **`token_hash` UNIQUE**, `user_id`, `kind` (`attendee\|operator`), `expires_at`, `rotated_from?`, `revoked_at?`, `last_seen_at`, `ip`, `user_agent` — *makes rotation, separate operator lifetimes and immediate revocation real rather than aspirational* |
| **platform_roles** ▣ | `user_id`, `role` (`support\|operator\|admin`), `granted_by`, `granted_at`, `revoked_at?` — *vTheatre staff authorization, entirely separate from `exhibitor_members` (§J.2)* |
| **operator_audit_events** ▣ | `id`, `actor_user_id`, `action`, `target_type`, `target_id`, **`reason`**, `before jsonb`, `after jsonb`, `ip`, `at` — *append-only, and **written in the same transaction as the action it records**, so an unaudited change is impossible rather than merely discouraged* |

**Key indexes and invariants**

| Purpose | Definition |
|---|---|
| Tonight/Tomorrow/Weekend | `screenings(status, starts_at)` |
| ▣ One *live* ticket per account per screening (MVP) | `CREATE UNIQUE INDEX one_live_ticket_per_screening ON tickets (screening_id, user_id) WHERE status IN ('issued','admitted','used')` — **the same predicate as the capacity formula**, so a revoked ticket both frees its seat and frees the buyer to purchase again. Group purchase, gifting and transfers are **Phase 2**, arriving as `ticket.recipient_email` + the existing claim-token flow. |
| ▣ Capacity | `unique capacity_reservations(order_id)`; `available = capacity − active reservations for unpaid orders − tickets WHERE status IN ('issued','admitted','used')`. The reservation is **consumed in the same transaction that issues the ticket**, so a seat is a reservation *or* a ticket, never both (§D.6) — and a `revoked` ticket returns its seat. |
| ⚠ Concurrency | `unique playback_sessions(ticket_id) where ended_at is null` — the invariant, in the database (see the atomic flow in §J) |
| Q&A voting | `unique qa_votes(question_id, user_id)` |

⚠ **Heartbeat retention.** At one row per session per 10s, a single 1,200-seat two-hour
screening writes ~860k `playback_events`. Left unbounded this becomes the largest table in the
system and the reason Postgres falls over. Therefore: `playback_events` is **range-partitioned
monthly on `at`**; heartbeats are **sampled** (every 6th persisted — 1/minute — while every
`error`, `drift > 2s`, `license` and `end` event is persisted in full); a per-screening
rollup is written at `ENDED`; raw partitions are dropped after **90 days**, rollups kept
indefinitely. Rights-holder audit needs grants, licenses and denials — not every tick.

---

# H. API Contract (MVP)

`/v1`, JSON, session cookie auth. All timestamps ISO-8601 UTC.

### Time & catalog
| Method | Path | Notes |
|---|---|---|
| `GET` | `/time` | ✧ `{requestId, serverReceivedAtEpochMs, serverSentAtEpochMs}` — **numeric epoch ms, the documented exception to this API's ISO-8601 rule**, because the NTP arithmetic of §D.5 requires numbers. Uncached, uncompressed. |
| `GET` | `/screenings?window=…&tz=…` | ⌘ **`tz` is required only for the relative windows** (`tonight`, `tomorrow`, `weekend`) — the server cannot otherwise know what "tonight" means. **`window=soon` is an absolute-time query and needs no `tz`**, which is what the anonymous first-load SSR renders (§C.2). Ordered by `starts_at`, territory-filtered by IP. |
| `GET` | `/screenings/:slug` | detail incl. exhibitor, segments, remaining capacity |
| `GET` | `/films/:slug/screenings` | showtime selection |

### Identity & ticketing
| Method | Path | Notes |
|---|---|---|
| `POST` | `/auth/magic-link` · `/auth/verify` · `POST /auth/logout` | |
| `GET` | `/me` · `GET /me/tickets` | |
| `POST` | `/orders` | ⚠ `{screeningId, email}` → `{orderId, statusToken, checkoutUrl}`. **Price resolved server-side.** ◆ Reservation committed **before** the Stripe call; session created via the saga of §D.6, not in a database transaction. ★ **Reservation `expires_at` === session `expires_at`**, one shared absolute instant (§D.6). `Idempotency-Key` required. |
| `GET` | `/orders/:id/status` | ⚠ Polled by the success page with `statusToken` → `{status, ticketId?}`. **The redirect never proves payment**; this does. |
| `POST` | `/tickets/:id/claim` | ⚠ Single-use signed token from the confirmation email; verifies email ownership and establishes a session on any browser. |
| `POST` | `/webhooks/stripe` | signature-verified; settlement truth. ⁂ Handles `checkout.session.completed`, `checkout.session.expired`, **`refund.created` / `refund.updated` / `refund.failed`**, `charge.dispute.created`. |
| `GET` | `/tickets/:id` | |
| `POST` | `/tickets/:id/check-in` | `issued → admitted`; ★ gated by **`canCheckIn()`** (§I.1b) — never an ordinal phase comparison |

### Screening runtime
| Method | Path | Notes |
|---|---|---|
| `GET` | `/screenings/:id/state` | ⛬ `{phase, operationalStatus, serverTime, transitionsAt, positionMs?}` — poll fallback |
| `WS` | `/screenings/:id/live` | ▣ `phase`, `operationalStatus`, `presence`, `house.message`, `qa.*` — **no countdown ticks**; the client renders the countdown from its own monotonic clock (§D.8) |
| `GET` | `/screenings/:id/presence` | ⌘ `{currentlyPresent, cities[], countries[], cumulativeAdmitted}` — *two distinct numbers with two distinct names; neither is called `checkedIn`* |
| `POST` | `/screenings/:id/questions` · `POST /questions/:id/upvote` | post-show only |

### Playback (the security-critical surface)
| Method | Path | Notes |
|---|---|---|
| `POST` | `/tickets/:id/playback-sessions` | **The gate.** Validates ticket + state + territory + capability + concurrency. ★ gated by **`canStartPlayback()`** (§I.1b) → `{sessionId, playbackToken, manifestUrl, drmPolicy, positionMs, serverTime, watermarkToken}` + signed CloudFront cookies. ★ Token lifetime and reusability per spike B2 (§J). |
| `POST` | `/playback-sessions/:id/heartbeat` | every 10s; ⛬ **carries client telemetry** (§D.5) → `{positionMs, serverTime, phase, operationalStatus, ok}`; renews lease; `ok:false` ⇒ stop |
| `DELETE` | `/playback-sessions/:id` | clean exit |
| `POST` | `/drm/license/:drmType` | **license proxy** — validates `playbackToken` binding, session liveness and expiry, ★ via **`canRenewLicense()`** (§I.1b), *before* minting a vendor license. Directly fixes S2. |

### Exhibitor
| Method | Path |
|---|---|

◆ **Phase 2, not MVP.** Revision 3 cut the self-service exhibitor product narratively but left
its whole API surface in the MVP contract — which would have meant building it regardless.
Deferred wholesale: `/exhibitor/films` CRUD, asset upload and transcode status, screening
create / publish / cancel, `/exhibitor/connect/onboard`. ◆ `exhibitor_members` roles are
**not** implemented beyond what the read-only view needs; an unused permission system is a
liability, not a head start.

⌘ **The MVP exhibitor surface is observation only:**

| Method | Path | Notes |
|---|---|---|
| `GET` | `/exhibitor/screenings/:id/sales` · `/report` | Sales, attendance, settlement summary |
| `WS` | `/exhibitor/screenings/:id/live` | Check-ins and attendance — observation only |
| — | *(house messages moved to the operator surface — see below)* | ✦ |

Everything else about standing an event up is done by an operator, alongside the partner,
through the endpoints below. That is what "operator-assisted" means *technically*, not just
narratively.

### ⛬ Operator (vTheatre staff only)

| Method | Path | Notes |
|---|---|---|
| `GET` | `/operator/attendees?q=<email\|code>` | §I.3 lookup — payment, ticket, client, DRM, session, errors |
| `POST` | `/operator/tickets/:id/resend` · `/change-email` · `/release-session` | The realistic premiere-night fixes; all audit-logged |
| `POST` | `/operator/orders/:id/refund` | ✧ Full or partial; promised by §I.3 and M7, previously absent from the contract. Step-up auth. |
| `GET` | `/operator/screenings/:id/reservations` | ⌘ Inspect unpaid-reservation volume (the abuse signal of §D.6) |
| `POST` | `/operator/screenings/:id/reservations/release` | ⌘ Bulk release — **expires each provider Session and confirms the expiry before releasing any seat** (§D.6) |
| `POST` | `/operator/screenings/:id/hold` · `/resume` · `/abort` | §I.2; **requires a reason**; never alters the time-derived phase |
| `GET` | `/operator/screenings/:id/health` | Live error rate, concurrent sessions, p95 drift, license failures |
| `POST` | `/operator/questions/:id/approve` · `/hide` · `/answered` | ▣ Q&A moderation — the UX promised it, the contract omitted it |

#### ✦ Operator provisioning — "operator-assisted" needs an implementation path

Revision 5 deleted the self-service exhibitor API and left M7 promising that an operator can
"create the film and screening, attach the presentation, publish" — with no endpoints to do it.
That is a UX description without a contract. The provisioning surface moves to the operator,
deliberately internal and unglamorous:

| Method | Path |
|---|---|
| `POST` · `PATCH` | `/operator/films[/:id]` |
| `POST` | `/operator/films/:id/assets` → presigned upload; `GET /operator/assets/:id` → ingest status |
| `POST` · `PATCH` | `/operator/screenings[/:id]` (draft) |
| `POST` | `/operator/screenings/:id/presentation` → assemble from `presentation_sources`, kick off packaging; `GET /operator/presentations/:id` → packaging status |
| `POST` | `/operator/screenings/:id/publish` — runs the §I timeline validation and freezes the presentation |
| `POST` | `/operator/screenings/:id/cancel` |
| `POST` | `/operator/screenings/:id/house-messages` | ✦ *see below* |
| `POST` | `/operator/exhibitors/:id/connect-link` | Operator-initiated Connect onboarding |

✦ **House messages move here too.** Revision 5 kept `POST /exhibitor/screenings/:id/house-messages`
while simultaneously declining to build exhibitor RBAC — a write endpoint depending on exactly
the authorization system we cut. We are not building a permission framework so a filmmaker can
type *"Welcome everyone, we begin in fifteen minutes."* The operator posts it, on their behalf,
during the show. Schema follows: `house_messages(author_user_id, author_type: operator|exhibitor)`,
so Phase 2 can let exhibitor members write directly without a migration.

Anything on this list may legitimately ship as an internal CLI or admin script rather than HTTP
for premiere #1 — but it must exist somewhere, and it must be written down.

---

---

# Verification

- **Domain correctness:** `pnpm test --filter @vtheatre/domain` — the clock/state-machine
  suite is the contract for the entire product.
- **API:** integration tests with testcontainers (Postgres + Redis); Stripe in test mode with
  the CLI forwarding webhooks locally.
- **The mechanic, end to end:** a Playwright test that seeds a screening starting 14 minutes
  in the past, buys a ticket, checks in, requests a grant, and asserts:
  ◆ **`video.currentTime` ≈ `feature_start_offset_ms + 840 000` ± 1 000 ms** (presentation-
  relative — the player's timeline starts at doors open), while
  **`ticket.first_position_ms` = 840 000 ± 1 000** (feature-relative — what the analytic
  means). Revision 3 asserted the feature-relative value against `currentTime` and would have
  failed by exactly the doors-to-feature offset.
- ⚠ **Clock tamper, applied *after* synchronization:** the same test, but the browser clock is
  moved by ±10 minutes *once the session is already established and playing*. This is the case
  the first draft's design would have failed — an offset captured at sync absorbs skew that
  existed at sync, not skew introduced later. Position must not move.
- ⚠ **The T+0 seam:** enter during `HOUSE_CLOSING` and assert that crossing into `FEATURE`
  produces no `loadstart`, ✧ **no fresh initial licence acquisition**, no audible gap, and
  lands within ±1s. (Vendor-directed renewals may occur; a *new* DRM session may not.)
- ⚠ **Autoplay:** verify in Chrome and Safari that audible playback starts from the
  `Take your seat` gesture, and that a forced `play()` rejection surfaces the recovery
  affordance without ever exposing a transport control.
- ⛬ **Doors-open grant:** `Take your seat` at T−25m must obtain a real grant and start real
  protected media in the ambience segment — the case Revision 2's §J gate would have refused.
  Assert one continuous media session from that click to the end of credits: no `loadstart`,
  ✧ no new DRM session, no unmute-without-gesture across the whole arc — renewals within the
  session are permitted and counted, not forbidden.
- ⛬ **Capacity is never double-counted:** a paid order must not simultaneously hold a
  reservation and a ticket. Assert `available` is identical immediately before and after
  settlement for a screening at capacity − 1.
- ⛬ **Operational health:** an operator hold refuses new grants and shows the house slate
  while **the clock keeps running**; resuming lands everyone at the true server position, not
  where they stopped. An abort denies entry and applies the refund policy. Both are
  audit-logged with a reason.
- ⚠ **Accessibility:** automated axe pass on every screen, plus a manual keyboard-only and
  screen-reader run of the entire arc — buy a ticket, enter the room, watch, leave — with
  captions enabled.
- **Security:** a license request without a ticket (403); with an expired grant (403); from a
  blocked territory (403); ⚠ a second concurrent session (first superseded within one
  heartbeat, and the *displaced* client stops); a client-supplied price (ignored).
- ⚠ **Commerce races:** redirect arriving before the webhook (success page must poll, not
  assume); a Checkout Session paid after its reservation expired (must refund, not oversell);
  a duplicate `POST /orders` with the same idempotency key (one order, one reservation);
  a partial refund (ticket survives); a full refund (ticket revoked, entry denied).
- ▣ **Webhook crash-safety — the failure that silently keeps the money.** Inject a fault
  *after* the `payment_events` insert and *before* the ticket insert, then let Stripe replay
  the event. A ticket must exist afterwards. Separately, replay a fully-settled event twice
  and assert exactly one ticket, one ledger set, and HTTP 200 both times.
- ⌘ **Settlement validation matrix** — each must refuse entitlement and leave no ticket:
  underpayment; currency mismatch; a foreign Connect account; a **test-mode event against a
  live order**; and each must *grant* correctly: a `$0` free ticket with no rail involvement;
  a `failed` refund leaving the ticket intact; **two distinct provider events describing the
  same refund** producing one refund row and one ledger entry.
- ⁂ **Saga partial failure:** Stripe creation succeeds but persisting the Session fails. Assert
  the reservation is **still held**, the order stays `creating_checkout`, and the sweeper
  adopts the existing Session rather than releasing the seat under a payable Session.
- ⁂ **Abort revocation bound:** an aborted screening stops licence renewals *immediately*, and
  existing bearer access (licence + CDN cookies) lapses within the upper bound selected by
  spike B2 — measured, then asserted against the number that spike actually produced.
- ★ **Simultaneous last seat:** fire two concurrent `POST /orders` at a screening with one seat
  remaining. Exactly one reservation is created; the other is refused **at reservation time**,
  before any money moves. Revision 6 tested settlement accounting but never this race.
- ⁂ **Out-of-order webhooks:** deliver `checkout.session.expired` *after* `completed` — the
  paid order must not be downgraded. Deliver **`refund.created` with `status='succeeded'`
  before `completed`** and assert the later completion **never leaves a live ticket**. (A
  merely-created refund is not yet succeeded and correctly leaves entitlement intact.)
- ✧ **Outbox durability:** crash between settlement commit and the email relay; assert the
  confirmation is **never lost**, and that duplicate provider submission is prevented by
  `dedupe_key` wherever the provider supports idempotency. Not "exactly once" — that is not
  a property a transactional outbox can offer across an external service.
- ★ **Policy functions, not phases:** assert `canCheckIn()` refuses `POSTSHOW` and `ENDED` —
  the exact case an ordinal `phase >= DOORS_OPEN` comparison would have allowed.
- ▣ **Refund returns inventory:** on a sold-out screening, refund one ticket and assert both
  that `available` becomes 1 **and that the same user can buy again** — the unique index must
  no longer match their revoked ticket.
- ▣ **Clock units and asymmetry:** assert the sync path never subtracts a raw
  `performance.now()` from a server epoch stamp; under simulated 200 ms / 50 ms asymmetric
  latency, assert the error is *bounded and recorded* rather than asserted to be zero.
- **Live rehearsal before the real premiere:** a full internal screening with 50+ staff and
  friends, at the real scheduled time, on staging, following `docs/runbook-screening.md` —
  ⛬ including a **deliberate abort drill** and at least one staged support incident (a typo'd
  email, an unsupported browser) resolved live through the operator console.
  **A premiere has no second take — we rehearse.**
