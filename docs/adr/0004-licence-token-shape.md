# 0004 — Playback/licence token lifetime and reuse

**Status:** Open. Decided from spike B2's measurements, not in advance.

## Context

An earlier revision specified a 120-second, single-use `jti`. EME does not guarantee exactly
one licence request per presentation — renewals, key rotation and multi-key content can all
produce further requests mid-film. A single-use token would reject legitimate ones **during
the feature**, which is the worst possible place to fail.

## Options

| | Shape |
|---|---|
| **a** | Short-lived token, reusable while the playback session is live — replay bounded by the session, not the token |
| **b** | A fresh licence token returned on **every heartbeat** — narrow window, no extra round trip |
| **c** | A dedicated mint endpoint per licence transaction |

**Leaning (b)** if the observed licence cadence permits: the heartbeat already exists and
already proves the session is alive.

## Related

This interacts with the abort-revocation bound. Short renewable licences plus
heartbeat-refreshed media cookies would shrink revocation to roughly 2–5 minutes, at the cost
of more renewal traffic and another mid-film failure mode. Measure the trade before taking it.

## Invariant that holds either way

One media element, one manifest, **one EME/DRM session** for the whole performance. No phase
transition causes a source reload or a fresh *initial* licence acquisition. Vendor-directed
renewal within that session is expected and allowed.
