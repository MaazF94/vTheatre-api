# 0007 — Timezone on first load

**Status:** Accepted.

## Context

The server does not know a viewer's timezone on first paint. IP-derived zones are not accurate
enough to print a showtime, and an anonymous visitor arriving from a shared premiere link has
no stored preference and no cookie. For a product distributed by shared link, **the first paint
is the product.**

## Decision

| Surface | First load (and every crawler) | After hydration |
|---|---|---|
| Event page | The Screening's promotional `display_timezone` — *"Saturday, October 10 · 8:00 PM CT"* | Enriched: *"8:00 PM CT · 6:00 PM your time"* |
| Catalogue home | `window=soon`, an **absolute-time query needing no `tz`** | Re-bucketed into Tonight / Tomorrow / Weekend |

`tz` is required **only** for the relative windows (`tonight`, `tomorrow`, `weekend`). The
resolved zone is persisted in a cookie for subsequent requests.

## Why not a site-wide fallback timezone

It would be wrong for most viewers and silently so. Rendering a neutral upcoming ordering is
honest; rendering "Tonight" in a timezone the viewer does not live in is not.

## Consequence worth keeping

Deterministic SSR is a feature: an iMessage or Slack unfurl must not invent a viewer-local
showtime based on whichever datacentre fetched the preview.
