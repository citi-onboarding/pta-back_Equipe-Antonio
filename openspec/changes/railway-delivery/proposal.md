## Why

S1-15 prepares the API for the client-facing DistriLux environment. The API will run on Railway, built from this repository's Dockerfile, with PostgreSQL on Supabase. Railway rejects BuildKit cache mounts whose id lacks its service prefix, so the current image cannot build there, and the hosting decision is not recorded anywhere: several documents still describe a Vercel deployment.

## What Changes

- Remove the two BuildKit cache mounts from the `pnpm install` steps of the Dockerfile, so any builder that rejects them can build the image. Local builds lose the pnpm store cache.
- Add a delivery guard test that fails when a cache mount returns to the Dockerfile.
- Add ADR-0005, which records hosting on Railway with Supabase, the trusted proxy hop count on Railway, how migrations are applied, how the ERP synchronization is scheduled, the international data transfer, and the free-plan limits.
- Replace the Vercel delivery notes in `docs/architecture.md`, the header comment of `.github/workflows/ci.yml`, the `TRUST_PROXY_HOPS` comment in `.env.example`, and the project context in `openspec/config.yaml`.
- Scope excludes any API behavior change, `src/shared/config/env.ts` and its messages, Railway or Supabase configuration, running the container smoke test in CI, a Railway configuration file, a migration workflow, and edits to accepted ADR-0002 or to the historical `add-user-authentication` documents.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. No spec-level behavior changes: the API serves the same contract from the same image targets. The change sets `skip_specs: true`.

## Impact

- **API** — No contract change. `openapi.json` is unchanged.
- **Database** — No migration. Migrations keep running through `prisma migrate deploy`, now against the Supabase session pooler.
- **Security** — `TRUST_PROXY_HOPS=1` on Railway keeps sign-in throttling per client address. ADR-0005 records the residual risk and a check after the first deploy.
- **Privacy** — Hosting the API and the database in the United States is an international transfer of personal data under the LGPD. ADR-0005 records it.
- **Observability** — No change.
- **Operations** — The image no longer uses the pnpm store cache, so local and CI-free container builds download dependencies on each build. The container smoke test still runs locally.
- **Documentation** — ADR-0005, the ADR index, `docs/architecture.md`, the CI header comment, the `.env.example` comment, the OpenSpec project context, and the change summary.
