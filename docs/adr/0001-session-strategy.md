---
title: ADR-0001
status: accepted
date: 2026-11-25
owners: []
tags: [authentication, sessions]
supersedes: null
superseded_by: null
---

# 0001: Session strategy

## Context

The DistriLux portal and mobile app need one authentication contract. The API may
run on multiple serverless instances, and the portal and API can have different
origins. S1-01 requires idle expiry, immediate sign-out, and authorization
against the user's current role.

## Decision

Issue an opaque random token at sign-in. Clients present it as
`Authorization: Bearer <token>`. Store only its SHA-256 digest in PostgreSQL,
along with the user reference and idle deadline. The server resolves the current
identity and role when authorizing access. Accepted session activity renews the
deadline using `SESSION_TTL_HOURS`, which defaults to two hours. Sign-out deletes
the current session. Conditional database writes prevent renewal of a session
that has expired or been revoked.

Every route under `/api/v1` requires a live session except
`POST /api/v1/auth/login`. The application layer mounts the authentication
middleware before protected routers, so a newly registered route is protected
without opting in. Operational routes and allowed cross-origin preflight stay
public.

## Consequences

### Positive

- The portal and mobile app can use the same contract across API instances.
- Sign-out takes effect on subsequent requests, and role changes take effect
  without issuing a new token.
- A stored token digest cannot be presented as the original bearer token.
- Protection by default prevents a new route from being exposed when its
  registration omits a guard.
- The two-hour idle window limits how long an unused token stays valid.

### Negative

- Authenticated requests depend on PostgreSQL and accepted activity writes to it.
- A bearer token can be replayed if exposed while its session remains active.
  Clients send tokens over HTTPS and the server keeps them out of logs.
- Expired sessions are rejected immediately. Periodic deletion of expired rows
  is separate operational work.

## Alternatives considered

### Self-contained JWT

Immediate revocation, idle renewal, and current-role checks would still require
server-side state or lookups. Opaque tokens keep that state in one place.

### Cookie-based session

Cookies would require cross-origin credential configuration for the portal and
a separate client integration pattern for mobile. Both clients already use the
authorization header.

### Eight-hour idle window

The first version defaulted to eight hours. Review found that an unused token
would remain valid longer than daily use requires. The window stays
configurable through `SESSION_TTL_HOURS`.

### Opt-in authentication per route

Each router would add the guard explicitly. A route registered without it would
be public by accident.

## References

- [OpenSpec design](../../openspec/changes/archive/2026-11-30-add-user-authentication/design.md)
- [Change summary](../changes/add-user-authentication.md)
- [ADR-0002: Sign-in throttling strategy](0002-sign-in-throttling-strategy.md)
