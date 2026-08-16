# vTheatre 2.0 — Product Specification

> **Status: Architecture approved.** M−1, containment, and technical validation are
> authorized. Commerce/media production implementation remains gated on the M−1 gate and the
> spike outcomes. See [`roadmap.md`](./roadmap.md).

> Part of the vTheatre 2.0 document set: [product-spec](./product-spec.md) ·
> [architecture](./architecture.md) · [data-and-api](./data-and-api.md) ·
> [roadmap](./roadmap.md) · [legacy-audit](./legacy-audit.md) ·
> [runbook-screening](./runbook-screening.md) · [ADRs](./adr/)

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
