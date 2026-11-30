---
title: ADR-0009
status: accepted
date: 2026-11-30
owners: [AntonioNetoG]
tags: [deployment, hosting, cors]
supersedes: null
superseded_by: null
---

# 0009: The portal is hosted on Vercel, not Railway

## Context

ADR-0005 states that the portal (`pta-web`) is also served from Railway. On
2026-11-30 the manager chose Vercel for the portal and made the `pta-web`
repository public, which removes the Vercel Hobby limit on private
organization repositories. The web repository records that decision in its own
ADR-0005. The API stays on Railway and the database on Supabase, as ADR-0005 of
this repository decides.

ADR-0005 is accepted, and an accepted ADR is never rewritten. This record
replaces only its sentence about the portal.

## Decision

- **Portal hosting.** The portal is built and served by Vercel from the `main`
  branch of `pta-web`, at `https://distrilux-portal.vercel.app`. It is not
  served from Railway.
- **Scope.** Every other part of ADR-0005 still holds: the API on Railway in US
  East, PostgreSQL on Supabase through the session pooler, releases from `main`,
  `TRUST_PROXY_HOPS=1` on Railway, manual migrations, and the Supabase Cron
  synchronization. ADR-0005 keeps the `accepted` status.
- **Cross-origin calls.** The portal and the API live on different origins.
  `CORS_ORIGINS` on Railway lists the exact portal origin, without a trailing
  slash or wildcard.
- **Startup message.** The `TRUST_PROXY_HOPS` startup error names Railway as
  the example host, because the API never runs on Vercel.

## Consequences

### Positive

- The documentation matches where each part of the system runs.
- The API configuration (`CORS_ORIGINS`, `TRUST_PROXY_HOPS`) is decided from
  the right hosts.

### Negative

- Two providers host the system, so a release of the portal and a release of
  the API happen separately and in a set order when the API origin changes.
- The portal's content security policy must list the API origin in
  `connect-src`, which ties a web release to the API address.

## Alternatives considered

### Rewrite ADR-0005

It would erase the history of the original plan, which the ADR process forbids.

### Mark ADR-0005 as superseded

Most of ADR-0005 is still valid. Superseding it would send readers to a record
that covers only the portal.

## References

- [ADR-0005: Hosting on Railway and Supabase](0005-hosting-on-railway-and-supabase.md)
- [`pta-web` ADR-0005: Host the portal on Vercel with a strict content security policy](https://github.com/citi-onboarding/pta-web_Equipe_Antonio/blob/main/docs/adr/0005-portal-hosting-on-vercel.md)
- [OpenSpec change](../../openspec/changes/archive/2026-11-30-production-api-docs/proposal.md)
- [Change summary](../changes/production-api-docs.md)
