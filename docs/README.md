# vTheatre 2.0 — Documentation

> Streaming gives you something to watch. vTheatre gives you somewhere to be.

vTheatre v1 (2020–2021) proved a genuinely original mechanic: a film plays on a schedule, and
if you arrive late you join **at the current position** — you missed the beginning, exactly as
you would at a physical theatre. That mechanic is buried inside a React Native app on Expo SDK
39 and a Spring Boot 2.4 backend, both years past end-of-life, both unbuildable with current
toolchains, and with **no server-side authentication of any kind**.

We are rebuilding as a **digital theatrical exhibition platform**. The primary domain object
becomes a **Screening** — a performance at a time, in a room, for an audience — not a Movie.

> **Status: Architecture approved.** M−1, containment, and technical validation are authorized.
> Commerce and media production implementation remain gated on the M−1 gate and the spike
> outcomes.

## The documents

| Document | What it covers |
|---|---|
| [product-spec.md](./product-spec.md) | Principles, users, the domain model, and the full UX arc from doors open to the room closing. Includes accessibility policy. |
| [architecture.md](./architecture.md) | System design, the media pipeline and continuous presentation, the server-authoritative clock, payments, DRM tiers, live infrastructure, repository layout, and the security model. |
| [domain-model.md](./domain-model.md) | **The heart of the product.** Screening phases, the four canonical authorization policies, operational health, and attendee support. |
| [data-and-api.md](./data-and-api.md) | Postgres schema, indexes and invariants, the HTTP/WS contract, and the verification plan. |
| [roadmap.md](./roadmap.md) | The M−1 commit gate, milestones M0–M8, the four-track first sprint, and open questions. |
| [legacy-audit.md](./legacy-audit.md) | What v1 actually is, its seven critical security findings, and the keep/port/replace/remove matrix. |
| [runbook-screening.md](./runbook-screening.md) | Show-night operations. A premiere has no second take. |
| [adr/](./adr/) | Decision records, including the ones still open pending spike results. |
| [vtheatre-2.0-plan.md](./vtheatre-2.0-plan.md) | The original consolidated plan these documents were split from. Kept for the changelog of ten review rounds. |

## Read this first

Three findings in the **running v1 system** need action independent of this rebuild:

1. `POST /getTokenLicense` is unauthenticated and takes `contentId` + `userId` from the request
   body — **anyone can mint a valid DRM licence token for any film** and decrypt it without a
   ticket.
2. `PaymentServiceImpl` charges `paymentRequest.getMovie().getTicketPrice()` — **the client
   sends the price.**
3. A **live Stripe secret key** and the **CloudFront private key** are committed to the
   repository and have been public since 2024.

See [legacy-audit.md §A.4](./legacy-audit.md). **Credential rotation is task A1 of the first
sprint and should not wait on anything else.**

## The next four things

1. **Rotate the exposed v1 credentials** (Stripe, PallyCon, CloudFront key pair).
2. **Turn the four policies in [domain-model.md](./domain-model.md) into executable tests** —
   they are pure functions, so they are testable before any infrastructure exists.
3. **Run spikes B1–B4** against real DRM systems and real browsers ([roadmap.md](./roadmap.md)).
4. **Get a film and a date on the calendar.** Everything past M2 waits on this, and that is
   the correct shape.
