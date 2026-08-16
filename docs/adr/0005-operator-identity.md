# 0005 — Operator authentication

**Status:** Accepted. Confirm the specific provider before M7.

## Decision

**Use a managed operator identity provider** (WorkOS, Auth0, Clerk or equivalent) for vTheatre
staff. `platform_roles` and `operator_identities` stay ours; authentication is theirs.
**Attendee authentication remains first-party** — magic links and claim links.

## Why

Operator endpoints can change an attendee's email, release their session, refund their money
and end a screening for the whole house. Those requirements need WebAuthn credential storage,
authentication challenges, TOTP factors, recovery codes and step-up reauthentication evidence.

Building that first-party is weeks of security-sensitive work that makes the premiere no
better, and getting it subtly wrong is worse than not having it. Attendee auth is the product
surface and is simple; operator auth is where the blast radius is.

## Consequences

- Map identities by the IdP's **stable subject**, never by email — `operator_identities`
  carries `UNIQUE (provider, subject)`. An email is reassignable and is not an identity.
- `sessions` stores a **hash** of the session credential, never the bearer value.
- `operator_audit_events` is append-only **in the database** — `REVOKE UPDATE, DELETE` from the
  application role plus a trigger. A log the app can rewrite is not an audit log.
