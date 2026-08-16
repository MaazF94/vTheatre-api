# vTheatre 2.0 — Architecture, Product Spec & Implementation Plan

> Streaming gives you something to watch. vTheatre gives you somewhere to be.

## Context

vTheatre v1 (built 2020–2021, last commit **2024-01-16** in both repos) proved a genuinely
original mechanic: a movie plays on a schedule, and if you arrive late you join at the
current position — you missed the beginning, exactly as you would at a physical theatre.
That mechanic is buried inside a React Native app on Expo SDK 39 and a Spring Boot 2.4
backend that are both years past end-of-life, cannot be built with current toolchains, and
have **no server-side authentication of any kind**.

We are rebuilding as a **digital theatrical exhibition platform**. The primary domain object
becomes a **Screening** (a performance at a time, in a room, for an audience), not a Movie.
The legacy repos are treated as documentation of product intent, not as a codebase to
preserve.

## Status & changelog

> **Status: Architecture approved. M−1, containment, and technical validation authorized.
> Commerce/media production implementation remains gated on M−1 and the spike outcomes.**

This document went through ten external review rounds. The corrections are folded into the
text below rather than narrated in place; markers (⚠ ⛬ ◆ ▣ ✦ ★ ✧ ⁂ ⌘) survive only where knowing *why*
a choice was made prevents someone re-introducing the bug.

| Rev | What changed |
|---|---|
| **1** | Initial plan from the legacy audit. |
| **2 ⚠** | Launch partner moved to a pre-M0 gate; MVP rescoped to one **operator-assisted** event; clock anchored to a monotonic timer; explicit countdown phase; ticketing/guest-checkout/capacity reworked; session concurrency given one atomic flow; DRM claims made evidence-based; **autoplay policy** and **accessibility** added (both previously absent). |
| **3 ⛬** | Presentation timeline extended back to **doors open** so `Take your seat` is a valid autoplay gesture; `DOORS_OPEN`/`HOUSE_CLOSING` added to the authorization gate; Presentation defined as an immutable per-Screening timeline; capacity consumed atomically with ticket issuance; Connect topology deferred to M−1; lobby chat and exhibitor-follow cut; `device_fingerprint` → `client_instance_id`; **operational-health model and attendee support tooling** added. |
| **4 ◆** | Timeline arithmetic corrected (`feature_start_offset_ms = doors_open_offset_s × 1000`); clock made NTP-style; Stripe Checkout removed from the DB transaction (saga + webhook dedup); Presentation↔Screening circular FK removed and `presentation_sources` added; exhibitor API surface moved to Phase 2; `CURTAIN_HELD` with exact player behaviour; single-use licence token deferred to the spike; `sales_close` separated from `admission_close`; operator authentication specified. |
| **5 ▣** | Webhook dedup moved **inside** the settlement transaction (a crash between them silently took payment without issuing a ticket); ticket **inventory-bearing statuses** defined so a refund frees the seat *and* permits repurchase; `creating_checkout` added to the order enum and Stripe reconciliation corrected; clock timestamp **units** fixed and the asymmetry claim made honest; Q&A moderation contract, `platform_roles` and `operator_audit_events` added; sprint **staffing** stated. |
| **6 ✦** | Operator **provisioning** API added (M7 promised it; no contract existed); house messages moved to the operator so no exhibitor RBAC is needed; concurrency **sequence diagram** corrected to match the Postgres-authoritative prose; **capacity locked at reservation time**, not only at settlement; checkout hold defined as one shared absolute instant with margin above the provider floor; **media authorization and DRM licences now end at `featurePlaybackEndsAt`, not event end**, closing a post-show access window; `CURTAIN_HELD` licence-renewal rule defined; `CANCELED`/`ABORTED` overlap removed; **timezone** made explicit (`tz` param, deterministic SSR); `auth_challenges`/`sessions` added so single-use is real; webhook dispatch made per-event-type; **reservation-abuse controls** added; order idempotency key made unique. |
| **7 ★** | Stripe object retrieval moved out of the settlement transaction; **outbox** added so a paid ticket always yields an email; webhook handlers guarded against out-of-order delivery; payment references normalized (session/intent/charge + unique refund & dispute refs); **order-status tokens separated from single-use challenges**; `ABORTED` re-stated as bounded-not-instant revocation; **ordinal phase comparisons replaced by four named domain policies**; drift sign and branch precedence defined; publish validation expanded; `DEGRADED` ownership and hysteresis specified. |
| **8 ✧** | Checkout-saga failure split into definitive / timeout / stored-failed so a payable Session never outlives its seat, and release always expires the provider Session first; **webhook rewritten to record provider *facts* and re-derive entitlement from the aggregate**, making every delivery order converge; outbox corrected to **at-least-once** with a `dedupe_key`; **millisecond rule** fixed two seconds-vs-ms comparisons; licence-renewal invariant reconciled with short renewable licences (one DRM *session*, renewals allowed); `operational_status` split into `derived_health` + `operator_override`; hold escalation made an alert, not an auto-abort; zero-price flow, `films.slug`, `caption_waivers`, `screening_programs`, operator refund and reservation-release endpoints added; `canPurchase` split into pure + transactional halves. |
| **9 ⁂** | Entitlement rule corrected (`net > 0` would have entitled an underpayment and could not express a free screening) with currency/account/mode validation; payment facts, `refunds.status` and **ledger object-level idempotency** added to the schema; `order.status` kept a lifecycle with refund/dispute state as computed summaries; **operator identity resolved to a managed IdP**, session credentials hashed, audit immutability enforced in the database; licence expiry expressed as an instant; ms conversions and `refund.*` event names swept; ADRs flagged for presence semantics and homepage timezone; three tests added (saga partial failure, refund-before-completion, abort revocation bound). |
| **10 ⌘** | *(editorial/schema, no architectural change)* Refund events upserted by `rail_ref` and dispute state reconciled; `refunds.revokes_ticket` dropped as derived; **ledger uniqueness given `NULLS NOT DISTINCT` + `direction`** (a nullable `party_id` defeated the constraint); `operator_identities` maps privileged users by IdP subject, never email; `sessions.token_hash UNIQUE`; `tz` required only for relative windows so anonymous SSR works; presence contradiction removed and split into `currentlyPresent` / `cumulativeAdmitted`; `press_quotes` given a home; settlement validation matrix added. |


### ▣ Next: split this document

It has done its job as a single artifact and is now past the point where further theoretical
review teaches more than the experiments will. Before implementation, split into:
`product-spec.md` · `architecture.md` · `adr/` · `data-and-api.md` · `roadmap.md` ·
`legacy-audit.md` · `runbook-screening.md` — and keep this changelog as the only history.


**Decisions locked with the user before planning:**

| Decision | Choice |
|---|---|
| MVP clients | **Web only** — responsive, production-quality. Share link → checkout → ticket → screening, no install. Playback/entitlement/screening-state decoupled from the web client so TV (first) and mobile (second) clients drop in later without touching the domain model. |
| DRM posture | Do **not** treat browser DRM as indie-only. Define explicit resolution/output tiers driven by DRM + device capability and future distributor requirements. |
| Backend | **TypeScript modular monolith: NestJS on Fastify + PostgreSQL.** Port valuable logic from Java; do not preserve Java for reuse alone. Media/DRM infra stays separable. No microservices, no Go, until real scale justifies extraction. |
| Payments | **Stripe Checkout + Stripe Connect** for web MVP, behind a pluggable `PaymentRail` interface. **vTheatre owns Orders, Tickets, entitlement, refunds and access.** Stripe/Apple/Google/RevenueCat are payment-validation mechanisms, never the source of truth. Defer concrete native billing until native apps are actually built, and re-read store rules then. |
| Showtime | **One absolute UTC instant per Screening** (`starts_at timestamptz`), rendered in the viewer's local timezone. Optional `display_timezone` for promotional copy only. No auto-generated regional showtimes in MVP — multiple performances = multiple Screening rows. **All state and position derive from server time, never the client clock.** |

---

# A. Existing System Audit

## A.1 Frontend — `MaazF94/vTheatre`

React Native 0.63 / React 16.13 on **Expo SDK 39** (Oct 2020), bare workflow (`ios/`,
`android/` checked in). 37 source files, ~4k lines.

| Area | Current state |
|---|---|
| **Navigation** | Two libraries at once: `@react-navigation` v5 for the stack, plus legacy `react-navigation` v4 / `react-navigation-stack` imported in `App.js` solely for `HeaderBackButton`. |
| **State** | No state manager. Domain state travels as navigation route params — `movie` (entire object), `showtime`, `selectedDate` (stringified `Date`), `username`, `licenseToken`. `App.js` duplicates the whole navigator twice for logged-in/out. |
| **Auth** | Cognito via `aws-amplify`; pool `us-east-2_pJhh6KuVF` hardcoded in `App.js`. **The only session check is `AsyncStorage.getItem("username") !== null`.** No Cognito JWT is ever sent to the API. "Enter As Guest" writes the literal string `"Guest"`. |
| **API** | `axios`, base `https://api.vtheatres.com/vtheatre/v1`. Every request carries a static committed header `aws_auth_token: NIVLHH8OQjlX6P6ZE6Hh` (`components/common/HttpHeaders.js`). |
| **Payments** | Android: `expo-payments-stripe` (deprecated) + Google Pay → backend charges via **legacy Stripe Charges API** (no PaymentIntents ⇒ no SCA/3DS ⇒ EU cards fail). iOS: `expo-in-app-purchases` (deprecated, removed from Expo SDK 47+) with a per-movie `iosProductId`. **`pk_live_…` publishable key committed** in `StripeConfigs.js`. |
| **Playback** | `react-native-video` `drm` prop → PallyCon; FairPlay (iOS) / Widevine (Android). `movie.drmEnabled === 0` plays a **plain CloudFront signed URL with no DRM at all**. |
| **Anti-piracy** | `expo-screen-capture` prevention + a screenshot listener that ejects to Home after 1s; `allowsExternalPlayback={false}`; backgrounding the app marks the ticket `ACTIVE` and foregrounding calls `navigation.goBack()`. |
| **Concurrency** | Ticket flips `INACTIVE` while watching — a crude single-session lock, but entirely client-driven: a crash leaves the ticket stuck `INACTIVE` and the user permanently locked out ("Ticket In Use"). |
| **Home** | Date carousel (yesterday / today / tomorrow / "Select Future Date"), movie cards with Showtimes + Movie Info accordions. Filters by **string comparison** of `startDate`/`endDate`. |

### A.2 The theatre mechanic — `components/movie/VideoPlayer.js`

This is the product, and it is ~15 lines:

```js
const movieShowtime = moment(showtime, "hh:mm a");        // "7:00 PM" → today, DEVICE-LOCAL
const movieDateTime = moment(selectedDate)
  .hours(movieShowtime.hours()).minutes(...).seconds(...);

intervalId = setInterval(() => {
  if (movieDateTime > moment(new Date())) {
    setTimeLeft(...);                                      // render countdown
  } else {
    clearInterval(intervalId);
    setShowCountdown(false);
    setPause(false);
    positionInStream = moment.duration(moment(new Date()).diff(movieDateTime));
    videoRef.current.seek(positionInStream.asMilliseconds() / 1000);   // ← late entry
  }
}, 1000);
```

Arrive early → countdown → auto-start at zero. Arrive late → immediate seek to elapsed
offset. No playback controls are rendered. **The intent is exactly right and must be
preserved.** The implementation has five fatal properties:

1. **Device-clock authoritative.** Changing the phone clock rewinds or skips the film.
2. **No timezone.** `"7:00 PM"` is parsed as local, so a "7pm show" is a different moment
   for every viewer. The audience is *not* actually synchronized — v1 never was.
3. **One seek, ever.** Buffering, drift and backgrounding desynchronize permanently with no
   re-sync.
4. **Latent `ReferenceError`.** `let positionInStream = …diff(movieDateTime)` at the top of
   the component reads `movieDateTime` before its `const` declaration (TDZ).
5. Nothing after `onEnd` — a 3-second "your movie has ended" toast, then Home. No credits,
   no post-show, no event close.

### A.3 Other frontend defects worth recording

- `movie.length` is a **string** (`"2 HR 15 MIN"`) parsed by `substr`/`indexOf` arithmetic,
  **duplicated in three files** (`Showtimes.js`, `HasTickets.js`, `FreeShowing.js`).
  `substr(0,1)` assumes a single-digit hour.
- `Showtimes.js:checkMissedShowtime` uses `Platform` without importing it → `ReferenceError`
  on the free-showing path.
- `refreshMovieFiles` POSTs the **entire Movie entity** back to the server to obtain fresh
  60-second CloudFront signed URLs, and is triggered by catching a 403 on the poster image.

## A.4 Backend — `MaazF94/vTheatre-api`

Spring Boot **2.4.0** (Nov 2020, EOL), **Java 8**, Gradle using the removed `compile`
configuration (breaks on Gradle 7+). ~2.5k lines. 3 controllers, 11 RPC-style endpoints
under `/vtheatre/v1`.

### Critical security findings

| # | Finding | Impact |
|---|---|---|
| **S1** | **No Spring Security dependency. No filter, no interceptor, no CORS config.** `aws_auth_token` is never read server-side. | Every endpoint is anonymous. |
| **S2** | `POST /getTokenLicense` is unauthenticated and takes `contentId` + `userId` from the request body. | **Anyone can mint a valid PallyCon license token for any film and decrypt it without a ticket.** This defeats the entire DRM investment. |
| **S3** | `PaymentServiceImpl` charges `paymentRequest.getMovie().getTicketPrice() * 100` — the **client sends the price**. | Buy any ticket for $0. |
| **S4** | `POST /updateTicketStatus` is unauthenticated and takes `username`. | Any attacker can set a stranger's ticket `INACTIVE` and lock them out of a screening they paid for. |
| **S5** | `POST /getTickets` / `/verifyTicket` take an arbitrary `username`. | Enumerate any user's purchase history. |
| **S6** | **Live Stripe secret key** `sk_live_…` committed in `application-dev.properties`; Stripe test key, PallyCon `sitekey`/`accesskey`/`siteid` in `application.properties`. | Full payment-account compromise. |
| **S7** | **CloudFront private key committed** at `src/main/resources/security/rsa/cf-pk.der`. | Anyone can sign URLs for the entire content bucket. |

> **S6/S7 require credential rotation now, independent of this rebuild.** Git history
> rewriting will not help — treat all committed secrets as public: rotate the Stripe keys,
> the PallyCon site/access keys, and the CloudFront key pair.

### Domain & data

- Entities: `Movie`, `Showtime`, `Ticket`, `VideoTimeWatched`. **No `User`** (Cognito is the
  user store; tickets key on a `username` string). No exhibitor, rights, territory,
  capacity, order or revenue concept anywhere.
- `Showtime.showtime` is a **VARCHAR** (`"7:00 PM"`). Ordering uses MySQL-specific
  `str_to_date(showtime,'%l:%i %p')` inside `@OrderBy` and a native query — schema locked to
  MySQL, no date and no timezone in the model.
- `Ticket` has no confirmation code (`TicketConstants.CODE_LENGTH = 7` is unused), no price
  paid, no currency, no order. Duplicate prevention relies on catching a generic `Exception`
  from a DB constraint.
- `ddl-auto=none` with **no migration tooling and no schema in the repo** — the DDL exists
  only inside the running RDS instance. Rebuilding the database from source is impossible today.
- `VideoTimeWatched` records `(hours, minutes, seconds, movieId)` with no user, no timestamp
  and no screening. Unusable as analytics.

### Other backend defects

- `getTokenLicense` builds the PallyCon token with an **empty policy** (`new
  PolicyBuilder().build()`). The ~20 `SecurityPolicyWidevine` / `Fairplay` / `PlayReady` /
  HDCP config classes are **dead code** — capability modelled, never wired up.
- `CloudFrontUtils` re-reads the private key and calls `File.createTempFile` **on every
  request**, never deleting it (temp-dir leak). Signed URL TTL is 60s.
- `MovieServiceImpl.getMovieByMovieId` calls `Optional.get()` with no presence check.
- iOS refunds call Apple's **deprecated** `verifyReceipt`, from the client, on every entry —
  rather than server-to-server App Store Server Notifications v2.
- `Base64Encoder`, `SHAUtil`, `StringEncrypter` are 2007-vintage vendor utilities
  reimplementing `java.util.Base64` and JCE. `StringEncrypter` uses AES-128-CBC with the
  PallyCon site key as raw key bytes and a hardcoded IV `"0123456789abcdef"` — that is
  PallyCon's mandated scheme, not a vTheatre bug, but it must be isolated behind an adapter.
- **Tests: `MovieControllerTest.java` is a 0-byte file**; `VtheatreApplicationTests` is the
  default `contextLoads` stub. Effective coverage: zero.

## A.5 Infrastructure

From the README and code: S3 + CloudFront (content), MediaPackage (DRM packaging), Cognito
(users), Elastic Beanstalk (API), RDS MySQL, Route 53, Amplify (app distribution).
**No IaC and no CI/CD configuration in either repository.** The running system is not
reproducible from source.

## A.6 What is genuinely worth preserving

Concepts, not code:

1. **Late entry lands at the current position.** The thesis.
2. **Countdown → auto-start** as the entry ritual.
3. **No pause / seek / rewind.**
4. **"Too Late!"** — a showtime closes once the film has finished.
5. **A ticket is bound to a performance** `(user, film, showtime, date)`, not to content.
6. **Single concurrent session** intent.
7. **Free showings** (price 0) for festivals, press and comps.
8. **Refund revokes admission.**
9. **Screen-capture prevention as an entry condition**, not a nag.
10. The **"SCREEN" auditorium visual** (`EnterTheatre.js`) — the one piece of theatrical UX
    that already exists.

---

# B. vTheatre 2.0 Product Specification

## B.1 Principles

1. **A Screening is an event, not a file.** Everything hangs off the performance.
2. **The server owns time.** Clients render; they never decide.
3. **Scarcity is a feature.** Fixed start, optional capacity, rights windows, and a real end.
4. **Missing the beginning is real.** Late entry joins in progress. Always.
5. **No controls.** Not because we forgot — because you can't pause a theatre.
6. **Presence before and after, never during.** Lights up: audience. Lights down: the film.
7. **The room belongs to the exhibitor.** vTheatre is the venue operator; exhibitors are the
   programmers.
8. **Simple architecture.** One deployable API, one database, until measurements say otherwise.
9. ⚠ **Everyone gets a seat.** Captions, audio description, keyboard and screen-reader access
   are entry conditions, not settings. "No transport controls" is a statement about the
   transport, never about access.

Explicitly **not** building, ever, in these terms: a browsable catalogue, watchlists,
recommendations, autoplay-next, resume-where-you-left-off, offline downloads, skip-intro,
star ratings, infinite scroll.

## B.2 Users

| Role | Needs |
|---|---|
| **Attendee** | Find what's on, buy a ticket in under 60s, be reminded, arrive, be in the room, watch, stay for the Q&A. |
| **Exhibitor** (filmmaker, festival, distributor, theatre, university, critic, creator) | Ingest a film, configure rights and DRM, schedule performances, price them, publish, watch sales, run the show, get paid, get a report. |
| **Rights Holder / Distributor** | Grant a licensed window to an exhibitor for specified territories and performance counts; see what was played and settle revenue. *(Modelled from day one; separate UI is Phase 2.)* |
| **vTheatre Operator** | Onboard exhibitors, monitor live screenings, intervene when a show is at risk, reconcile payouts. |

## B.3 Domain model (conceptual)

```mermaid
erDiagram
    RIGHTS_HOLDER ||--o{ FILM : owns
    FILM ||--o{ FILM_ASSET : has
    FILM ||--o{ RIGHTS_WINDOW : "licensed by"
    RIGHTS_HOLDER ||--o{ RIGHTS_WINDOW : grants
    EXHIBITOR ||--o{ RIGHTS_WINDOW : holds
    EXHIBITOR ||--o{ AUDITORIUM : operates
    EXHIBITOR ||--o{ SCREENING : presents
    AUDITORIUM ||--o{ SCREENING : hosts
    FILM ||--o{ SCREENING : "shown at"
    RIGHTS_WINDOW ||--o{ SCREENING : authorizes
    DRM_POLICY ||--o{ SCREENING : governs
    SCREENING ||--|| PRESENTATION : "performed as"
    PRESENTATION ||--o{ PRESENTATION_SOURCE : "assembled from"
    FILM_ASSET ||--o{ PRESENTATION_SOURCE : "contributes"
    SCREENING ||--o{ TICKET : admits
    SCREENING ||--o{ REVENUE_SPLIT : "settles by"
    USER ||--o{ ORDER : places
    ORDER ||--o{ TICKET : yields
    TICKET ||--o{ PLAYBACK_SESSION : authorizes
    PLAYBACK_SESSION ||--o{ PLAYBACK_EVENT : emits
    SCREENING ||--o{ QA_QUESTION : collects
    SCREENING ||--o{ HOUSE_MESSAGE : hosts
```

`Showtime` from v1 dissolves into `Screening.starts_at`. A "showtime" in the UI is simply a
Screening rendered in the viewer's timezone. `Territory` is an ISO-3166 code list on the
Screening (and on the Rights Window), not a table — a table buys nothing at MVP scale.

**Virtual Auditorium** is a durable, branded room owned by an exhibitor ("Sundance Screening
Room 1"): house branding, default capacity, house slate/pre-show, and the presence
namespace. MVP auto-creates one house auditorium per exhibitor.

## B.4 Core workflow

```mermaid
flowchart LR
  A[Exhibitor ingests Film] --> B[Configure rights + DRM policy]
  B --> C[Create Screening<br/>time, price, capacity, territories]
  C --> D[Publish → public URL]
  D --> E[Attendee buys ticket]
  E --> F[Doors open T-30]
  F --> G[Pre-show T-10]
  G --> H[Feature T+0<br/>synchronized, no controls]
  H --> I[Credits]
  I --> J[Post-show Q&A]
  J --> K[Ended → report + payout]
```

---

# C. UX Architecture

**Visual identity.** Near-black ground (`#0A0A0B`), warm off-white type, a single accent
drawn from the legacy house red (`#7E0808` → refined to a deeper `#8B1A1A`), generous
negative space, large editorial serif for titles against a tight sans for UI. Sparse motion:
a slow fade to black at showtime, a house-lights dim. **No rows of thumbnails. No carousels.
No hover-to-autoplay.** Every surface answers *when*, then *what*.

## C.1 Screen map

```mermaid
flowchart TD
  H["1 · What's Playing"] --> D["2 · Screening Detail<br/>(the shared event link)"]
  D --> S["3 · Showtime Selection"]
  S --> P["4 · Ticket Purchase"]
  P --> T["6 · Ticket Detail"]
  H -.-> MT["5 · My Tickets"]
  MT --> T
  T --> AU["7 · Auditorium / Doors Open"]
  AU --> CD["8 · House Closing<br/>countdown"]
  CD --> PS["9 · Pre-show"]
  PS --> F["10 · Feature Presentation"]
  T -.late arrival.-> LE["11 · Late Entry"]
  LE --> F
  F --> CR["12 · Credits"]
  CR --> QA["13 · Post-screening Q&A"]
  QA --> E["14 · Screening Ended"]
  E --> H
```

## C.2 Screen behaviour

**1 · What's Playing / Home.** Ordered strictly by time, never by popularity. Sections:
**Tonight → Tomorrow → This Weekend → Coming Soon**. Each entry is a Screening, showing
title, exhibitor ("presented by"), local start time with an ambient relative marker
("in 2 hours"), runtime, price, and scarcity state (`47 tickets left` / `Sold out` /
`Final performance`). Empty state is deliberate and confident, not apologetic: *"Nothing
tonight. Doors open again Thursday."* Live-updating "starting soon" band pinned at top when
a screening the viewer holds a ticket for is within 45 minutes.

**2 · Screening/Event Detail.** One-sheet layout: key art, title, exhibitor, synopsis, cast,
runtime, rating, language/subtitles, **trailer**, and **editorial press quotes with
attribution** ⚠ — rejecting audience star ratings does not mean rejecting criticism; a
premiere page without a trailer and a pull-quote is not a premiere page. Prominently: **this
performance's date and time in the viewer's timezone**, doors time, what the evening includes
(pre-show, Q&A with named guests), **which accessibility tracks are available** (captions,
subtitles, audio description), and the house rules stated plainly — *"Starts at 8:00 PM sharp. No pausing, no rewinding.
Arrive late and you'll join in progress."* Territory-blocked visitors see an honest
unavailable state, not a broken page.

✦ **The server does not know the viewer's timezone on first paint**, and IP-derived zones are
not accurate enough to print a showtime — an anonymous first-time visitor arriving from a
shared premiere link has no `home_timezone` and no cookie. So:

⁂ **The catalogue home has the same problem and needs the same answer.** `tz` is required, but
a first-time anonymous visitor sends none — so the homepage **cannot SSR "Tonight"**. It renders
a neutral *upcoming* ordering until hydration, then re-buckets into Tonight / Tomorrow /
Weekend once the browser's zone is known. Document this rather than reaching for a site-wide
fallback zone that will be wrong for most viewers.

| Stage | Renders |
|---|---|
| **SSR (first load, and every crawler)** | The Screening's promotional `display_timezone`: *"Saturday, October 10 · 8:00 PM CT"* |
| **After hydration** | Enriched with `Intl.DateTimeFormat().resolvedOptions().timeZone`: *"8:00 PM CT · 6:00 PM your time"* |
| **Subsequent requests** | The resolved zone persisted in a cookie and sent as `tz` |

Deterministic SSR is a feature, not a compromise: an iMessage or Slack unfurl must not invent a
"viewer-local" showtime based on whichever datacentre fetched the preview.

**3 · Showtime Selection.** Only when a Film has multiple Screenings. A vertical list of
performances with date, local time, exhibitor, price and remaining capacity. Sold-out and
past performances render struck-through, not hidden — scarcity is legible only if you can see
what you missed.

**4 · Ticket Purchase.** Stripe Checkout, redirect flow. Pre-checkout we render the attendee's
own summary: *film, performance, local time, price*. ⚠ **Email is required** and guest
checkout is permitted: a provisional account is created, and the confirmation email carries a
single-use **claim link** that proves ownership and signs you in on any browser. Capacity is
held for the **checkout window (35 min)**, ending at the *same absolute instant* as the Checkout Session (§D.6). ⚠ On return
the success page shows *"Confirming your payment…"* and **polls settlement** — the redirect is
never treated as proof — then reveals the ticket with an "Add to calendar" `.ics`.

**5 · My Tickets.** Two groups: **Upcoming** and **Past**. Upcoming tickets show a live
relative countdown and a call-to-action that changes with screening state: `Doors open in
2h 14m` → `Doors are open — take your seat` → `Starting now` → `In progress — join late`.

**6 · Ticket Detail.** A theatrical stub: film, exhibitor, auditorium, date, local time,
seat-free admission, confirmation code, and the house rules restated. The primary button is
state-driven, matching (5). Refunded/cancelled tickets are visibly voided.

**7 · Auditorium / Doors Open.** The room. House lights up. The legacy `SCREEN` arc is
elevated into a full auditorium frame: the exhibitor's branding on the proscenium, key art
on the screen, and a soft ambient audience layer — **`312 checked in · from 47 cities`**,
with a slow-scrolling city list (subject to the k-anonymity floor in §C.3), and — optionally —
**curated house messages from the exhibitor**. ⛬ **No attendee chat in premiere #1** (see
below). Entering sets the ticket to `ADMITTED` (server-side).

⛬ **`Take your seat` starts the real presentation.** Revision 2 said this button was the
autoplay gesture, but also refused playback grants during `DOORS_OPEN` — so there was nothing
authorized to play at the moment of the click, and the gesture could not reliably arm audio
for later. Worse, WebKit will *pause* playback if you unmute without a fresh gesture, so
"start muted now, unmute at T−0" is not safe either.

> ⛬ **The presentation timeline now begins at doors open.** Position 0 is the house-ambience
> slate, not the pre-show. `Take your seat` creates the media element, calls `play()` inside
> the gesture handler on a **genuinely authorized, DRM-protected source**, and that same
> element, manifest, DRM session and audio session stay alive through ambience → countdown →
> pre-show → feature → credits. ✧ Nothing is ever re-sourced, re-initialised or unmuted without a
> gesture.

The cost is a longer packaged presentation (a ~30-minute low-bitrate still slate). For a
single operator-assisted premiere that is entirely acceptable, and it buys the one thing that
matters: **the audio session is established during a real user interaction, half an hour
before it is needed.** If `play()` still rejects, we surface one honest affordance —
*"Tap to start sound"* — which resumes at the server position and never exposes a transport
control.

**8 · House Closing / Countdown.** ⚠ Its own phase (`HOUSE_CLOSING`), with its own duration,
distinct from the pre-show. The house lights dim, presence recedes, and a large monospaced
countdown takes the screen: *"Please silence your phone."* ⛬ The player is **already
playing** — it has been since the attendee took their seat — so this is a change of on-screen
treatment, not a media event. The countdown is driven by the monotonic server clock of §D.5.

**9 · Pre-show.** The configured pre-show — slate, distributor ident, filmmaker intro,
trailers — plays in the *same element*, non-seekable. It ends exactly at T+0 because it is
not a separate asset: ⚠ pre-show and feature are **one continuous presentation** with the
feature beginning at a known offset (§D.4). Nothing switches at T+0, so there is no reload
and no DRM startup cost at the single most unforgiving moment of the evening.

**10 · Feature Presentation.** Full-bleed, black, no transport chrome: no progress bar, no
scrubber, no play/pause, no time remaining. A single auto-fading overlay on first entry:
*"Now playing."* A **per-session watermark** (short opaque token) drifts at low opacity on a
slow schedule. Presence is completely suppressed. If the tab is hidden the film keeps
running — you don't get the reel back for stepping out. Drift correction is silent (§D.5).

⚠ **"No controls" is about transport, not about access.** Always available: volume and mute,
fullscreen, **caption/subtitle track selection**, **audio-description track selection**, and
full keyboard and screen-reader operation (§C.4).

**11 · Late entry.** Buying or entering after T+0 is a first-class path, not an error. The
interstitial is explicit and warm: *"The film started 14 minutes ago. You'll join in
progress."* → single button `Take your seat`. Player opens at the server-computed position.
◆ **Two different cutoffs, previously conflated.** "Sales close after 20 minutes" says nothing
about someone who *bought* at T+15 and opens their ticket at T+25:

| Field | Meaning | Default |
|---|---|---|
| `sales_close_offset_s` | After this, the screening can no longer be **bought** | T+20m |
| `admission_close_offset_s` | After this, an existing ticket can no longer be **used** to enter | unset — *ticket-holders may enter until the feature ends* |

The defaults are deliberate: stop selling to people who would arrive at the credits, but never
lock out someone who already paid. Both are exhibitor-settable, and `admission_close` must be
≥ `sales_close`. A ticket presented past admission close routes to (14) with an honest
explanation rather than a dead button.

**12 · Credits.** The feature continues into its credits — we do not cut. The house
communicates that the room is still in session with a low `Stay for the Q&A with the director`
strip after the credits' start marker.

**13 · Post-screening Q&A.** House lights up. Layout: ▣ **an embedded third-party host stream**
(committed for premiere #1, §D.8) plus a **question rail** where attendees submit and upvote
questions. ▣ Moderated from the **operator console** — approve, hide, mark answered — since
there is no exhibitor dashboard in MVP. Text-only from the audience: no audience video, no
audience audio.

**14 · Screening Ended.** The room closes. *"That's the show. Thanks for coming."* Credits
the exhibitor and links to **their next screening** — ⛬ a link, not a one-tap follow.
"Follow" implies follower graphs, notification preferences, unsubscribe semantics and
marketing consent, none of which prove the screening concept; it moves to Phase 2. The ticket
is now visibly spent. No replay, no "watch again" — that is the point.

## C.3 Audience presence rules

| Phase | Presence shown |
|---|---|
| Doors open | Check-in count, city/country list, curated house messages ⛬ (no attendee chat) |
| House closing | Check-in count only, fading |
| Pre-show | Nothing |
| Feature | **Nothing** |
| Credits | Nothing |
| Post-show | Attendance count, question rail, upvotes |
| Ended | Final attendance ("You were one of 1,204.") |

⚠ **Privacy floor.** A city is only ever displayed once at least **5 attendees** share it;
below that it aggregates up to country, and below 5 at country level it is dropped entirely.
A 40-person festival screening must not broadcast "1 viewer in Ithaca, NY" — that is a single
identifiable person. Presence is coarse geo only (city, country), derived from IP at check-in,
never stored at finer resolution and never shown to other attendees as a per-person row.

⛬ **Attendee chat is cut from premiere #1.** `437 guests have taken their seats · New York ·
Los Angeles · Chicago · London · Toronto · +31 cities` already establishes that you are not
alone, which is the entire job. Chat, by contrast, drags in moderation, spam, abuse reporting,
blocking, rate limiting, display names, retention policy and privacy review — and demands
operator attention during the ninety minutes when the operator is least able to give it. The
exhibitor can post **curated house messages**; the audience speaks afterwards, in the Q&A,
where what they say is about the film. Restore attendee chat in Phase 2, or earlier if the
launch partner specifically wants it.

## C.4 Accessibility ⚠

Absent from the first draft; a genuine omission rather than a scope decision. A cinema that
locks out deaf and blind audiences is not a cinema. Target: **WCAG 2.2 AA**.

| Area | Requirement |
|---|---|
| **Captions / subtitles** | Required for the feature at ingest — a screening cannot be published without a caption track or an explicit, recorded exhibitor waiver. WebVTT sidecar or in-manifest; user-selectable; styling (size, background) persisted per user. |
| **Audio description** | Supported as an alternate audio track selectable in the same menu. Not mandatory for MVP, but the pipeline, manifest and player must carry it from day one — retrofitting alternate audio into a packaging pipeline later is expensive. |
| **Keyboard** | Every interactive element reachable and operable. In the auditorium: `M` mute, `F` fullscreen, `C` captions, `↑/↓` volume. Deliberately **no** `Space` or `←/→` bindings — the transport genuinely does not exist. |
| **Screen readers** | The auditorium is an ARIA live region announcing phase changes ("Doors open", "The film begins in 2 minutes", "Now playing", "The film has ended"). Countdown announces at coarse intervals, not every second. |
| **Focus management** | Focus moves deliberately across phase transitions and is never trapped; a visible focus ring survives the dark theme. |
| **Motion** | `prefers-reduced-motion` disables the house-lights dim and the countdown pulse. ⛬ It **attenuates** the watermark — coarser repositioning at longer intervals — rather than disabling it. An accessibility preference must never be a switch that turns off a content-protection control, or it becomes the first thing an attacker sets. |
| **Contrast** | The dark house palette is verified at AA for all text, including the low-contrast ambient presence layer. |
| **Non-visual entry** | The purchase, ticket and check-in flows are fully operable without sight or a mouse. If someone can buy a ticket, they can get into the room. |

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

# E. Legacy Migration Matrix

| Subsystem | Verdict | Reasoning |
|---|---|---|
| Late-entry position logic | **Port** | The product thesis. Reimplemented server-authoritative with drift correction. |
| Countdown → auto-start ritual | **Port** | Correct UX; rebuild on server clock. |
| "No playback controls" | **Port** | Elevated from "we didn't render them" to a real constraint. |
| "Too Late!" / showtime-ended | **Port** | Becomes the `ENDED` state + last-admission cutoff. |
| Ticket bound to a performance | **Port** | Becomes `Ticket → Screening`. |
| Single-session lock (`INACTIVE`) | **Port (concept), Replace (mechanism)** | Right idea; client-driven and fails closed on crash. ▣ Becomes a **Postgres partial-unique invariant** with an atomic supersede (§J); Redis only caches the active session id. |
| Free showings (price 0) | **Port** | Needed for festivals/press/comps. |
| Refund → revoke admission | **Port** | Becomes webhook-driven, not client-polled. |
| Screen-capture prevention | **Port** | Web equivalent is weaker; compensated by watermarking. |
| `SCREEN` auditorium visual | **Keep (as design reference)** | Redrawn, but the idea survives. |
| PallyCon token builder (Java) | **Port** | ~200 lines of real vendor logic → TS, behind a `DrmProvider` interface. Its dead policy classes get *wired up* this time. |
| CloudFront URL signing | **Replace** | Signed **cookies** scoped to a screening, not per-object 60s URLs; key from Secrets Manager, no temp-file-per-request. |
| Spring Boot API | **Replace** | EOL, unbuildable, no auth, thin CRUD. Not worth carrying. |
| MySQL schema | **Replace** | No migrations, no schema in repo, MySQL-specific `str_to_date` ordering, VARCHAR showtimes. → Postgres + Drizzle migrations. |
| Cognito auth | **Replace** | Never actually enforced. → sessions issued by our API (▣ **magic links + claim links; no passwords in MVP**), so entitlement and identity live together. |
| Stripe Charges API | **Replace** | Legacy, no SCA. → Checkout + PaymentIntents + Connect. |
| Expo IAP (iOS) | **Remove (for now)** | Web-only MVP. Native billing deliberately deferred. |
| `expo-payments-stripe` | **Remove** | Deprecated and unmaintained. |
| React Native app (Expo 39) | **Replace** | 6 years EOL, unbuildable. Web first; TV, then mobile, rebuilt fresh. |
| Two navigation libraries | **Remove** | Artifact of an incomplete migration. |
| Route-params-as-state | **Remove** | Replaced by server state + typed contracts. |
| `Base64Encoder` / `SHAUtil` | **Remove** | Hand-rolled reimplementations of stdlib. |
| `StringEncrypter` | **Port (isolated)** | Vendor-mandated AES scheme; wrap it, don't spread it. |
| Dead DRM policy classes | **Port (as config)** | Their *shape* is the right model — this time actually populated. |
| `VideoTimeWatched` | **Remove** | No user, no timestamp, no screening. → `playback_event`. |
| `aws_auth_token` header | **Remove** | Security theatre; never validated server-side. |
| Committed secrets + CF private key | **Remove + rotate immediately** | Independent of this rebuild. See S6/S7. |
| Elastic Beanstalk / manual infra | **Replace** | → ECS Fargate + Terraform. |
| Test suite | **Replace** | There isn't one. |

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

# I. Screening State Machine

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> SCHEDULED: publish
    SCHEDULED --> DOORS_OPEN: T − feature_start_offset
    DOORS_OPEN --> HOUSE_CLOSING: T − house_closing − preshow
    HOUSE_CLOSING --> PRESHOW: T − preshow_duration
    PRESHOW --> FEATURE: T + 0
    FEATURE --> CREDITS: T + credits_start_from_feature
    CREDITS --> POSTSHOW: T + feature_duration
    POSTSHOW --> ENDED: T + feature_duration + postshow_duration
    ENDED --> [*]
    SCHEDULED --> CANCELED: exhibitor cancels
    DOORS_OPEN --> CANCELED: exhibitor cancels
    HOUSE_CLOSING --> CANCELED
    PRESHOW --> CANCELED
    CANCELED --> [*]
    note right of FEATURE
      Failure after the feature begins is NOT CANCELED.
      phase stays time-derived; operationalStatus = ABORTED (see §I.2)
    end note
```

⚠ **`HOUSE_CLOSING` is new.** The first draft's UX had a countdown screen and a pre-show as
distinct experiences, while the state machine had only `PRESHOW` — so the countdown had no
phase and no duration field. It now has both.

**The explicit timeline**, all offsets relative to `T = screening.starts_at`, all durations
carried on the `presentation` row so the schedule and the media can never disagree:

```
wall clock                              phase            presentation position
─────────────────────────────────────────────────────────────────────────────────
T − feature_start_offset_ms ─────────── DOORS_OPEN       0
   ( ≡ T − doors_open_offset_s )                         house ambience; `Take your
                                                         seat` starts real media
T − house_closing_duration_ms
  − preshow_duration_ms ──────────────── HOUSE_CLOSING    doors_segment_duration_ms
T − preshow_duration_ms ─────────────── PRESHOW          + house_closing_duration_ms
T + 0 ───────────────────────────────── FEATURE          feature_start_offset_ms
T + credits_start_from_feature_ms ───── CREDITS
T + feature_duration_ms ─────────────── POSTSHOW
T + feature_duration_ms
  + (postshow_duration_s × 1000) ─────── ENDED   ⁂ ms

feature_start_offset_ms   = doors_open_offset_s × 1000
doors_segment_duration_ms = feature_start_offset_ms
                          − house_closing_duration_ms
                          − preshow_duration_ms
```

★ **Publish-time validation** — a Screening whose schedule disagrees with its packaging cannot
be published. All of:

✧ **Every domain computation is in milliseconds.** The `_s` fields are a storage/authoring
convenience and are converted **once, at the edge**. Revision 7 compared seconds to
milliseconds twice; the fix is a rule, not two patches.

```
doors_open_offset_s × 1000     ===  feature_start_offset_ms
doors_segment_duration_ms      >=   0     // countdown + pre-show fit the doors window
presentation_duration_ms       ≈    feature_start_offset_ms + feature_duration_ms
                                          // ✧ EQUALITY within an explicit encoder
                                          //   tolerance — a bare >= permits unexplained
                                          //   playable tail content after the credits
credits_start_from_feature_ms  >    0  AND  <  feature_duration_ms   // REQUIRED in MVP
sales_close_offset_s × 1000    <=   admission_close_offset_s × 1000  // when both set
admission_close_offset_s × 1000 <=  feature_duration_ms   // ✧ was s vs ms
presentation.status            ===  'ready'
captions present OR caption_waiver_id IS NOT NULL
```

✧ `credits_start_from_feature_ms` is **required** for MVP rather than optional. The alternative
is specifying exactly how `derivePhase()` collapses `CREDITS`, and an optional field that
silently changes the phase machine is worse than one required field at ingest.

State is a **pure function of server time and the screening row** — derived, never a stored
mutable field. This makes it impossible to desynchronize and trivially testable. A materialized
`status` column exists only for `draft` / `published` / `canceled`.

| State | Server behaviour | Client behaviour |
|---|---|---|
| **DRAFT** | Not publicly readable. | ⌘ Operator-only in MVP. |
| **SCHEDULED** | Sells tickets, holds capacity. Rejects playback grants. | Detail page, countdown to doors, "Add to calendar". |
| **DOORS_OPEN** | ⛬ Accepts `check-in`. Presence + house messages live. **Grants issued** — position lands in the ambience segment. | Auditorium (7). House lights up, check-in count. `Take your seat` starts the real presentation. |
| **HOUSE_CLOSING** ⚠ | Grants issued; position in the countdown segment. | Countdown (8). Media already playing; only the treatment changes. |
| **PRESHOW** | Grants issued; position inside the pre-show region of the presentation. | Pre-show plays (9), sound up, same element. |
| **FEATURE** | Grants issued. Position per §D.5. ◆ Sales close at `sales_close_offset_s`; entry for existing ticket-holders continues until `admission_close_offset_s` (unset by default). Presence suppressed. | Full-bleed player (10/11). No transport controls. Silent drift correction. |
| **CREDITS** | Same as FEATURE — playback is continuous, we do not cut. | "Stay for the Q&A" strip (12). |
| **POSTSHOW** | Grants refused for the feature. Q&A open; questions + upvotes accepted. | Q&A room (13). House lights up. |
| **ENDED** | All grants refused; open sessions terminated; report generated; payout job enqueued. | Ended screen (14). |
| **CANCELED** | Full refunds issued; ticket-holders notified; grants refused. | Cancellation notice + refund confirmation. |

**Client rule:** the client may *predict* the next transition to animate smoothly, but a
heartbeat's `phase` always wins and takes effect immediately.

## ★ I.1b · Canonical policies — never ordinal phase comparisons

Revision 6 wrote check-in as *"requires phase ≥ `DOORS_OPEN`"*. Phases are an ordered list, so
that expression also admits `POSTSHOW` and `ENDED` — anyone could "check in" to a screening that
finished an hour ago. Comparisons over an enum are a bug waiting for a new phase to be added.
Every decision gets a **named pure function** in `packages/domain`, called by the API, the
operator console and the tests alike:

```ts
isSalesWindowOpen(screening, now)                            // ✧ PURE: published, not canceled
                                                             //   /aborted, before sales_close
reserveCapacity(tx, screening, order)                        // ✧ TRANSACTIONAL: the seat check
                                                             //   cannot be pure — it needs a lock
canCheckIn(screening, ticket, now)                           // ticket live; phase ∈ admissible set;
                                                             // before admission_close; not canceled
                                                             // /aborted; never past feature end
canStartPlayback(phase, operationalStatus)                   // ∈ {DOORS_OPEN…CREDITS} ∧
                                                             //   status ∈ {HEALTHY, DEGRADED}
canRenewLicense(session, phase, operationalStatus, now)      // live session; allowed under
                                                             //   CURTAIN_HELD; refused on ABORTED;
                                                             //   never past featurePlaybackEndsAt
```

Membership in an explicit set, never `>=`. These four are the security-critical surface of the
whole product, and they should be the most heavily tested functions in the codebase.

## ⛬ I.2 · Operational health — the second, orthogonal dimension

The unresolved question "what happens if the screening fails?" is not a refund policy. It is a
missing state model, and cinema has unusual failure semantics: you cannot tell 1,200 people to
refresh and resume where they left off, because there is no "where they left off."

The temptation is to let an operator move the screening's phase. **That must not happen** —
phase is derived from time, and that property is the foundation everything else rests on. So
health is a **separate axis**:

```ts
phase            = derivePhase(screening, serverNow)   // pure, time-derived, never written

// ✧ TWO COLUMNS, TWO WRITERS — never one field with two authors
derivedHealth    = HEALTHY | DEGRADED                  // system, from telemetry
operatorOverride = null | CURTAIN_HELD | ABORTED       // operator only, with a reason

effectiveOperationalStatus = operatorOverride ?? derivedHealth
```

✧ Revision 7 kept a single `operational_status` while assigning it two different owners — so a
telemetry write could race an operator's hold, and every writer would have needed bespoke
conditional logic to avoid clobbering the other. Two columns and a resolution rule remove the
race by construction: the override always wins, and a held or aborted screening can never
revert to `HEALTHY` because telemetry happened to recover.

◆ **Named `CURTAIN_HELD`, not `PAUSED_BY_OPERATOR`, because nothing pauses.** The presentation
keeps advancing — which is both the theatrical rule and a hard technical requirement, since
§C.2's whole autoplay strategy rests on one gesture-started media element that is never
interrupted. Programmatically restarting audible playback afterwards is exactly what we
designed the doors-open timeline to avoid. So a held curtain is a *presentation* change, not a
*media* change:

| | Behaviour under `CURTAIN_HELD` |
|---|---|
| Media element | Stays alive. Never paused, never re-sourced. |
| DRM session | Stays alive. No re-licence on resume. |
| Presentation | Keeps advancing at the server position. |
| Video | Covered by an opaque house-curtain slate. |
| Audio | Suppressed via gain/volume — **not** `pause()`. |
| Heartbeats | Continue, so we see the room recover in real time. |
| New grants | Refused. |
| On resume | Slate lifts, audio returns, revealing the current server-authoritative position. |

✦ **The authorization rule must distinguish three things during a hold**, or the curtain kills
the very pipeline it exists to protect. If the licence proxy applied the blanket
`operationalStatus ∈ {HEALTHY, DEGRADED}` gate to *existing* sessions, a CDM renewal mid-hold
would be refused and the presentation would die underneath the slate:

| Operation | During `CURTAIN_HELD` |
|---|---|
| **Start** a new playback session | **Refused** — no new seat enters a held house |
| **Heartbeat** on a live session | **Allowed**, returning `ok: true` with `operationalStatus: CURTAIN_HELD` |
| **Licence renewal** for an already-authorized live session | **Allowed**, subject to the original ticket and session entitlement |

✦ **State plainly, including to distributors: `CURTAIN_HELD` is an operational presentation
control, not cryptographic revocation.** A hostile modified client could ignore the overlay
while its existing licence remains valid. That is an accepted and deliberate trade — the
alternative is tearing down the DRM session, which would make recovery impossible and hand
every honest attendee a broken film.

★ **And `ABORTED` is not instant cryptographic revocation either.** Revision 6 said it "stops
licences." It does not: an already-issued DRM licence and already-issued CloudFront cookies
stay valid until *their own* expiry. CloudFront validates a signed cookie by signature and time
policy on each request — there is no per-session revocation lookup, and withdrawing a signing
key is a blunt platform-wide emergency measure, not a per-screening control. The honest
contract, and the one to state to distributors:

> `ABORTED` immediately stops **new grants, licence renewals, and every compliant client**.
> Access already in flight expires at a **documented upper bound**, not instantly.

That bound is a decision for spike B2/B4: **short renewable licences plus heartbeat-refreshed
media cookies** would shrink it to roughly 2–5 minutes, at the cost of more renewal traffic and
another failure mode mid-film. Aggressive renewal trades reliability for revocation speed, and
we should measure that trade before choosing it rather than assume the tighter number.

★ By the same honesty, `featurePlaybackEndsAt + grace` means the film remains fetchable
**through the grace period** — it is not gone the instant the credits end. Quantify the grace,
keep it small, and say the real number.

**Spike B4 must test hold → resume in Chrome and Safari**, since a suppress/restore cycle is
the one place a browser might still demand a fresh gesture — ✦ and must exercise a **licence
renewal during the hold** wherever the chosen DRM system renews inside a practical test window.

| Status | Meaning | Attendee sees | Playback grants |
|---|---|---|---|
| `HEALTHY` | Normal. | The film. | Issued |
| `DEGRADED` | Elevated errors — license failures, rebuffering, a CDN region misbehaving. | Nothing. The show continues. | Issued |
| `CURTAIN_HELD` ◆ | The emergency brake. Wrong asset started, audio missing, DRM vendor down. | A house slate: *"We're sorting out a problem. Please stay in your seat."* | **Refused**; live sessions hold per the table below |
| `ABORTED` | The performance is over and did not complete. | *"Tonight's screening couldn't continue."* + what happens next. | Refused; refund policy applied |

★ **Who owns each value**, since "operator-set" was too broad — `DEGRADED` is derived, not
chosen:

| Value | Owner | Rule |
|---|---|---|
| `HEALTHY` ⇄ `DEGRADED` | **System**, from heartbeat telemetry | Enter `DEGRADED` when the error/rebuffer rate exceeds the threshold for **60s**; return to `HEALTHY` only after **180s** below it. The asymmetric hysteresis stops a borderline screening flapping between states and spamming the operator mid-show. |
| `CURTAIN_HELD`, `ABORTED` | **Operator only**, with a logged reason | Never automatic. No threshold should ever be able to stop a premiere by itself. |

An operator-set value always outranks the derived one: a held or aborted screening does not
silently revert to `HEALTHY` because telemetry recovered.

Deliberate consequences:

- ⁂ **The clock keeps running during a hold.** The film does not wait for the audience — that
  is the whole premise. ⁂ A curtain hold is a *held curtain*, not a rewind. If the fault is
  fixed at T+37, the film resumes at T+37, and the audience has genuinely missed those
  minutes. Anything else quietly turns vTheatre into on-demand video with a countdown.
- **Attendees can never stop the film.** ⁂ Only an operator can hold the curtain, only for the whole house, and every
  such action is audit-logged with a reason.
- ⁂ **Among operational statuses, only `ABORTED` triggers the refund policy** (`CANCELED`, a ⌘ *lifecycle status*, refunds too) — which is an open question (§ Unresolved) that
  must be answered *before* the first premiere, not during it.

## ⛬ I.3 · Attendee support — an MVP requirement

Someone at premiere #1 will have a typo'd email, a corporate firewall, an unsupported browser,
a FairPlay failure, an HDCP-confused monitor, or a confirmation in their spam folder. Without
a support surface, the operator's only tool during the show is guesswork.

**Attendee-facing:** one persistent *"Having trouble getting in?"* link on the ticket and
auditorium screens → a short self-help page (browser check, HDCP note, resend confirmation) →
a contact path that reaches the operator with the session context already attached.

**Operator-facing:** a lookup by email or confirmation code returning the whole picture at a
glance —

```
maya@example.com · TICKET 4KX9QW2
  payment    paid           19:12:04   $12.00
  ticket     admitted       19:58:41
  client     Safari 18 · macOS 15
  drm        FairPlay · Tier 1 · license OK  19:58:43
  session    active · last heartbeat 20:02:13 · drift 0.3s
  errors     none
```

plus the actions that resolve the realistic failures: **resend confirmation**, **change
email** (audit-logged), **release a stuck session**, **issue a refund**. This is plausibly
worth more to the first premiere than any feature cut from it.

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
