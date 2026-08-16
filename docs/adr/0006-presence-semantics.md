# 0006 — What "checked in" means

**Status:** Accepted.

## Context

`437 guests have taken their seats` is ambiguous between *cumulative admissions* and
*currently connected*, and the two diverge badly once people close tabs. A single city-count
sorted set cannot both expire individual attendees and keep exact per-city totals.

## Decision

**Two numbers, two names. Neither is called `checkedIn`.**

| Field | Meaning | Source |
|---|---|---|
| `currentlyPresent` | Who is in the lobby right now | Redis `ZSET` scored by last heartbeat, trimmed on read |
| `cumulativeAdmitted` | Who came at all | Tickets with status `admitted` or `used`, computed at `ENDED` |

City counts are **aggregated from the surviving sorted-set members after trimming** — never a
second counter, which drifts the moment a session expires.

## Consequences

The lobby shows presence; the ended screen shows attendance. A HyperLogLog is the wrong
structure for the first (it cannot remove members) and unnecessary for the second.
