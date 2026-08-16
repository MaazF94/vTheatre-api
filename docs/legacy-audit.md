# vTheatre v1 — Legacy System Audit

> **Status: Architecture approved.** M−1, containment, and technical validation are
> authorized. Commerce/media production implementation remains gated on the M−1 gate and the
> spike outcomes. See [`roadmap.md`](./roadmap.md).

> Part of the vTheatre 2.0 document set: [product-spec](./product-spec.md) ·
> [architecture](./architecture.md) · [data-and-api](./data-and-api.md) ·
> [roadmap](./roadmap.md) · [legacy-audit](./legacy-audit.md) ·
> [runbook-screening](./runbook-screening.md) · [ADRs](./adr/)

Audit of the v1 React Native app and Spring Boot API as of their final commit
(**2024-01-16**), plus the keep/port/replace/remove decision for every subsystem.

**The three findings in §A.4 marked S6/S7 require credential rotation regardless of
whether this rebuild proceeds.**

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
