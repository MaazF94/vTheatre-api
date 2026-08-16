# Screening Runbook

> A premiere has no second take. This document is rehearsed before it is used.

**Status: skeleton.** Fill in the blanks marked `‹›` at the M−1 gate, once there is a real
film, a real date and a real partner. Rehearse it end to end (M8) before the first premiere,
including a deliberate abort drill and at least one staged support incident.

Related: [domain-model.md](./domain-model.md) for phases and operational health,
[architecture.md](./architecture.md) for the systems involved.

---

## The show

| | |
|---|---|
| Film | `‹title›` |
| Exhibitor | `‹name›` |
| Feature starts (UTC) | `‹T›` |
| Doors open | T − 30m |
| Capacity | `‹n›` |
| Q&A host + provider | `‹name›` / `‹provider›` |
| Operator on duty | `‹name›` |
| Second pair of eyes | `‹name›` |
| Partner contact during show | `‹name, phone›` |

## Before the day

- [ ] Presentation packaged and `status = ready`; captions present or waiver recorded.
- [ ] Publish validation passed (see `domain-model.md` — it asserts the timeline identities).
- [ ] End-to-end rehearsal completed on staging at the real wall-clock time.
- [ ] Abort drill rehearsed. Everyone knows who can call it.
- [ ] Q&A embed tested **in the post-show room**, not just in isolation.
- [ ] Load test run at `‹expected audience × 3›` concurrent at T+0.
- [ ] Alerting live: licence failure rate, grant failure rate, p95 drift, WS connect rate.

## T−60m

- [ ] Operator console open on the live screening dashboard.
- [ ] Confirm `derived_health = HEALTHY`, no `operator_override`.
- [ ] Confirm sales/attendance figures reconcile against the payment provider.
- [ ] Confirm the Q&A stream is live or scheduled and the host is present.

## T−30m — doors open

- [ ] Verify the auditorium loads and `Take your seat` starts media (this is the autoplay
      gesture; if it fails, nobody gets sound later).
- [ ] Watch check-in rate. A flat line means a funnel problem, not a quiet night.
- [ ] Post the exhibitor's house message.

## T−10m to T+0

- [ ] Watch grant success rate. Every attendee should now hold a live playback session.
- [ ] Watch p95 drift. It should be near zero before the feature starts.
- [ ] **Do not deploy anything.** Change freeze from T−60m to `ENDED`.

## During the feature

Watch, and do nothing unless something is wrong. The film runs itself.

| Symptom | Action |
|---|---|
| Isolated attendee cannot enter | Attendee lookup by email/code; resend, change email, or release a stuck session |
| Licence failures climbing | Check vendor status. If broad, consider a curtain hold |
| Drift rising across the room | Check CDN and clock endpoint health |
| Wrong asset playing, no audio, catastrophic stream fault | **Curtain hold** (below) |

## Curtain hold

A held curtain, **not a pause**. The presentation keeps advancing — the clock does not wait for
the audience, and that is the premise. If the fault clears at T+37, the film resumes at T+37
and those minutes are genuinely gone.

1. `POST /operator/screenings/:id/hold` **with a reason** (audit-logged, step-up auth).
2. Attendees see the house slate; audio is suppressed. The media element and DRM session stay
   alive — this is why recovery is possible at all.
3. Fix the fault. Communicate with the partner.
4. `POST /operator/screenings/:id/resume`. Attendees land at the true server position.

**At 10 minutes held**, a critical alert fires demanding explicit reaffirm-or-abort. It does
**not** auto-abort — a machine does not get to end someone's premiere on a timer.

## Abort

Only when the performance cannot complete. `POST /operator/screenings/:id/abort`, with a reason.

- Stops new grants and licence renewals immediately, and stops every compliant client.
- Access already in flight expires at the bound from [ADR 0004](./adr/0004-licence-token-shape.md)
  — **not instantly**. Say so honestly if asked.
- Triggers the refund policy: `‹decide at M−1 — full refund, pro-rata, or credit›`.

## After the show

- [ ] Confirm `ENDED`; all sessions closed; tickets moved `admitted → used`.
- [ ] Screening report generated; ledger reconciles against the payment provider.
- [ ] Capture the success metrics from `roadmap.md` — conversion, check-in rate, playback-start
      success, T+0 reliability, p95 drift, completion, Q&A retention, refund/support rate.
- [ ] Send the partner their numbers **the same night**.
- [ ] Write up what broke and what surprised you, while it is fresh.
