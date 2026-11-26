## Context

See [proposal.md](proposal.md) for the motivation. The Dockerfile builds a `migration` target and a non-root `runtime` target from shared stages. The `dependencies` and `production-dependencies` stages run `pnpm install` with `--mount=type=cache,id=pnpm,target=/pnpm/store`. Railway builds the last target, `runtime`, and accepts a cache mount only when its id is written literally as `s/<service-id>-<path>`. Railway cannot read build arguments or environment variables in that id.

The process runs continuously on Railway, in the United States, because Railway has no South American region. The client-facing environment follows `main`, so updates reach it through the weekly release pull requests. PostgreSQL runs on Supabase in `us-east-1`. Supabase serves direct connections over IPv6 only, and Railway has no outbound IPv6 by default, so the API connects through the Supavisor session pooler on port 5432. The production image omits the Prisma CLI because it is a development dependency.

## Goals / Non-Goals

**Goals:**

- Hold the delivery invariant: the Dockerfile contains no BuildKit cache mount. A guard test enforces it, because no other check runs the Railway builder.
- Record the hosting decision and its operating rules in one ADR that later readers can find.

**Non-Goals:**

- Infrastructure as code for Railway or Supabase.
- Automating migrations or deploys from CI.

## Decisions

- **Remove the cache mounts instead of prefixing them.** Writing a Railway service id into the Dockerfile would tie the repository to a single Railway service in a single environment. Alternatives rejected:
  - Hardcode the `s/<service-id>-` prefix. It breaks for the second environment and for any service recreated later.
  - Keep a second, Railway-only Dockerfile. Two delivery definitions drift apart, and the smoke test covers only one.
  - Switch Railway to its automatic Node builder. The deployed artifact would differ from the image the smoke test verifies.
- **Enforce the invariant with a text-level guard test in `tests/delivery/`.** The test reads the Dockerfile and fails when it finds `--mount=type=cache`. It runs in `pnpm test` and therefore in CI. Alternative rejected: rely on Railway build failures, which surface only after a release reaches `main`.
- **`TRUST_PROXY_HOPS=1` on Railway.** Railway's public edge either overwrites `X-Forwarded-For` or appends the connecting address to it; Railway staff give both answers. In both cases, with one trusted hop, Express takes the rightmost entry, which is the address the edge received. Railway documents `X-Real-IP` as the client address header. Reading it would change the sign-in throttling behavior and its specification, which is outside this change. The manager accepted this value on 2026-11-26.
- **Apply migrations from the releaser's machine.** `pnpm db:migrate:deploy` runs against the Supabase session pooler from the commit being released, before the release merge. Additive migrations let the running version continue unchanged beside the new tables. Alternatives rejected:
  - A Railway pre-deploy command. The runtime image has no Prisma CLI.
  - A CI migration workflow. It needs database credentials in GitHub, and it is deferred until the team automates releases.
- **Schedule the ERP synchronization with Supabase Cron.** It sends `POST /api/v1/erp-sync/run` with `X-Sync-Secret`, which is the contract S1-05 defines. Alternatives rejected:
  - Railway cron. It is unavailable on the Free plan.
  - Vercel Cron. It sends `GET` with `Authorization: Bearer`, which the route rejects by design.

## Risks / Trade-offs

- **Slower builds.** Container builds download dependencies on every run without the pnpm store cache → Accepted. Builds are free on Railway, and the smoke test stays local.
- **A wrong proxy count shares one throttling counter.** If another proxy or a CDN sits in front of Railway's edge, the rightmost entry stops being the client, and every client shares one address counter. Twenty failures would then block sign-in for everyone → ADR-0005 records a check after the first deploy:
  - make twenty failed sign-ins from one network, each with a different email;
  - then sign in successfully from another network.
- **Free-plan limits.** The Railway trial lasts 30 days. After it, Free services sleep when idle, the first request may return 502, and Railway cron and custom domains are unavailable. Supabase Free pauses projects after seven days of low activity → The manager decides the plan before the trial ends. A wake-up request before each scheduled synchronization covers sleeping services.
- **International transfer.** Personal data processed and stored in the United States is an international transfer under the LGPD → Recorded in ADR-0005 for the privacy documentation.

## Migration Plan

1. Merge this change into `develop`. Before the weekly release to `main`, the manager configures the Railway services and their variables.
2. After the release deploys, verify `/health/live`, `/health/ready`, and the proxy check above.
3. Rollback: redeploy the previous Railway deployment. No data or schema change is involved.
