---
title: ADR-0001
status: proposed
date: 2026-11-24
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
deadline using `SESSION_TTL_HOURS`, which defaults to eight hours. Sign-out deletes
the current session. Conditional database writes prevent renewal of a session
that has expired or been revoked.

## Consequences

### Positive

- The portal and mobile app can use the same contract across API instances.
- Sign-out takes effect on subsequent requests, and role changes take effect
  without issuing a new token.
- A stored token digest cannot be presented as the original bearer token.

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

## References

- [OpenSpec design](../../openspec/changes/add-user-authentication/design.md)
- [Change summary](../changes/add-user-authentication.md)
