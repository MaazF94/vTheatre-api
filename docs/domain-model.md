# vTheatre 2.0 — Screening Phases & Operational Health

> **Status: Architecture approved.** M−1, containment, and technical validation are
> authorized. Commerce/media production implementation remains gated on the M−1 gate and the
> spike outcomes. See [`roadmap.md`](./roadmap.md).

> Part of the vTheatre 2.0 document set: [product-spec](./product-spec.md) ·
> [architecture](./architecture.md) · [data-and-api](./data-and-api.md) ·
> [roadmap](./roadmap.md) · [legacy-audit](./legacy-audit.md) ·
> [runbook-screening](./runbook-screening.md) · [ADRs](./adr/)

The screening clock, the phase machine, the four canonical authorization policies, the
operational-health dimension, and attendee support. **This is the heart of the product** —
`packages/domain` implements it as pure, I/O-free TypeScript, and everything else calls it.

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
