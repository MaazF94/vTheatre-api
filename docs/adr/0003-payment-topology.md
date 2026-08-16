# 0003 — Charge topology and merchant of record

**Status:** Open. Resolved at the **M−1 commit gate**, with an accountant. Blocks M3.

## Context

The plan's candidate is a **destination charge with a single connected destination**: vTheatre
takes `application_fee_amount`, the exhibitor is the sole destination, and any rights holder
settles off-platform.

## The tension

A destination charge transfers to the connected account **on capture**. That directly
contradicts the "hold funds until the show actually runs" posture, which is far safer for a
platform whose product can fail publicly and visibly. **Both cannot be true.** If we want to
hold, the topology is separate charges and transfers, or another Connect configuration.

## What must be decided

- Merchant / business of record.
- Who bears chargebacks, refunds and negative balances.
- Sales-tax / VAT responsibility and registration.
- **Transfer timing**: at purchase, or after the screening completes successfully.
- Partial-refund policy.

## Consequences

`revenue_splits` and `ledger_entries` exist from day one so the multi-party path is a code
change rather than a migration. Do not finalize destination charges before this closes.
