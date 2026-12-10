---
title: ADR-0035
status: proposed
date: 2026-12-09
owners: [Bruno Rodrigues]
tags: [security, http]
supersedes: null
superseded_by: null
---

# 0035: Forbid caching of every API response

## Context

The sign-in response carries a bearer token, and the private routes carry customer and credit data. Nothing told browsers or intermediate caches not to keep them (finding S3-34-A2). Some routes authenticate outside the shared session middleware, so a rule tied to that middleware would miss them.

## Decision

Every response under `/api/v1` carries `Cache-Control: no-store`. One middleware is mounted on `/api/v1` before any other handler, so refusals, errors and future routes are covered. A route must not replace the header.

## Consequences

### Positive

- No token or customer data is left in a cache.
- A new route is covered without opting in.

### Negative

- Clients cannot cache any API response, even one without personal data. A route that needs caching requires a new decision.

## Alternatives considered

### On sign-in and after the session middleware

It would leave out the synchronization run that an administrator calls, which authenticates inside its own route, and the refusals made before the session is checked.

### One middleware per router

A new router could forget it.

## References

- [Change summary](../changes/forbid-api-response-caching.md)
- [ADR-0001: Session strategy](0001-session-strategy.md)
