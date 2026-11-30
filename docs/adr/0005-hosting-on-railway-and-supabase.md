---
title: ADR-0005
status: accepted
date: 2026-11-26
owners: [AntonioNetoG]
tags: [deployment, hosting, database, privacy]
supersedes: null
superseded_by: null
---

# 0005: Hosting on Railway and Supabase

## Context

DistriLux, a real company, needs a client-facing environment by 2026-11-30. The
API, the portal, and the mobile app live in three private repositories owned by
the `citi-onboarding` GitHub organization. The Vercel Hobby plan cannot deploy
private repositories owned by an organization and is limited to non-commercial
use. Vercel Pro is billed per team member. The manager chose Railway, starting
on its free plans, and PostgreSQL on Supabase.

The API is a long-running Express server. Its Dockerfile builds a non-root
`runtime` target and a `migration` target. Railway builds the last target and
accepts a BuildKit cache mount only when its id is written literally as
`s/<service-id>-<path>`. Railway has no South American region. Supabase serves
direct connections over IPv6 only, and Railway has no outbound IPv6 by default.

Sign-in throttling derives the client address from Express `trust proxy`, which
`TRUST_PROXY_HOPS` sets (ADR-0002). The ERP synchronization (S1-05) needs an
external scheduler that sends `POST /api/v1/erp-sync/run` with `X-Sync-Secret`.

## Decision

- **API hosting.** The API runs as a Railway service built from this
  repository's Dockerfile, in the US East region. The portal (`pta-web`) is also
  served from Railway.
- **Environment and releases.** The client-facing environment tracks `main`, so
  updates reach it only through the release pull requests from `develop`.
- **No cache mounts.** The Dockerfile uses no BuildKit cache mount.
  `tests/delivery/dockerfile.test.ts` enforces this.
- **Database.** PostgreSQL runs on Supabase in `us-east-1`. The API connects
  through the Supavisor session pooler on port 5432. The Supabase Data API stays
  disabled, because the API is the only database client.
- **Trusted proxies.** `TRUST_PROXY_HOPS` is `1` on Railway. Railway's edge
  either overwrites `X-Forwarded-For` or appends the connecting address to it, and
  in both cases Express takes the rightmost entry. After the first deploy, verify
  that addresses stay separate:
  - make twenty failed sign-ins from one network, each with a different email;
  - then sign in successfully from a second network.
- **Migrations.**
  - Before merging a release, the person who releases it runs
    `pnpm db:migrate:deploy` against the session pooler, from the release commit.
  - Migrations stay additive, so the running version works beside the new schema.
  - Never run `migrate dev`, `db push`, or `migrate reset` against Supabase.
- **ERP synchronization.** Supabase Cron sends the hourly synchronization request
  through `pg_net`.
- **Secrets.** Connection strings, keys, and secrets live only in Railway
  variables and in the manager's password manager.

## Consequences

### Positive

- The image that the local smoke test verifies is the image that Railway runs.
- The process is long-running, so one replica applies the general request limit
  to all traffic.
- Releases stay reviewable: nothing reaches the client-facing environment
  without a release pull request.
- No new runtime dependency or service is added to the code.

### Negative

- **Latency.** Users in Brazil reach a server in the United States, and Railway
  has no closer region.
- **International transfer.** Personal data, such as user emails and customer
  contacts copied from the ERP, is processed and stored in the United States. This
  is an international transfer under LGPD article 33, and the privacy
  documentation must cover it.
- **Free-plan limits.**
  - The Railway trial lasts 30 days.
  - After it, Free services sleep when idle, the first request may return `502`,
    and Railway cron jobs and custom domains are unavailable.
  - Supabase Free pauses a project after seven days of low activity and has no
    daily backups.
  - The manager must choose a plan before the trial ends. A sleeping API needs a
    wake-up request before each scheduled synchronization.
- **Manual migrations.** They depend on the person who releases, until a CI
  workflow automates them.
- **Slower container builds.** Builds download dependencies every time, without
  the pnpm store cache.
- **Proxy chain.** If another proxy or a CDN is placed in front of Railway's
  edge, `TRUST_PROXY_HOPS` must change, or every client shares one address
  counter (ADR-0002).
- **Container smoke test.** It still runs only locally. Running it in CI is a
  possible next step that costs GitHub Actions minutes.

## Alternatives considered

### Vercel Hobby

It cannot deploy private repositories owned by a GitHub organization, and it is
limited to non-commercial use.

### Vercel Pro

It is billed per team member, and every commit author must belong to the team.
The cost was not approved for the first delivery.

### Supabase in São Paulo

It would keep data stored in Brazil, but every database round trip would cross
between continents, because the API runs in the United States. The international
transfer would remain, because the API already processes the data there.

### Railway cron for the ERP synchronization

It is unavailable on the Railway Free plan. Supabase Cron works on the free plans
of both providers.

### Prefixed cache mounts or a Railway-only Dockerfile

A literal service id ties the image to one service in one environment. A second
Dockerfile would drift from the one the smoke test verifies.

### Railway's automatic Node builder

Railway would build a different artifact from the image that the smoke test
verifies.

### Railway pre-deploy migrations

The runtime image has no Prisma CLI, which is a development dependency.

## References

- [OpenSpec change](../../openspec/changes/archive/2026-11-30-railway-delivery/proposal.md)
- [Change summary](../changes/railway-delivery.md)
- [ADR-0002: Sign-in throttling strategy](0002-sign-in-throttling-strategy.md)
- [Railway Dockerfile builds and cache mounts](https://docs.railway.com/builds/dockerfiles)
- [Railway public networking specs](https://docs.railway.com/networking/public-networking/specs-and-limits)
- [Railway Free plan and trial](https://docs.railway.com/pricing/free-plan)
- [Supabase connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres)
- [Supabase pg_net](https://supabase.com/docs/guides/database/extensions/pg_net)
- [Vercel project collaboration on Hobby](https://vercel.com/docs/deployments/troubleshoot-project-collaboration)
