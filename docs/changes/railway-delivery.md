---
change_id: railway-delivery
date: 2026-11-26
status: shipped
owners: [AntonioNetoG]
tags: [deployment, docker, hosting]
related_adrs: [ADR-0005]
openspec_change: openspec/changes/archive/2026-11-30-railway-delivery/
---

# S1-15 Railway delivery

## Objective

Let Railway build and run the API image for the client-facing DistriLux
environment, with PostgreSQL on Supabase, and record the hosting decision that
replaces the Vercel assumption in the documentation.

## Change made

- The `dependencies` and `production-dependencies` stages of the Dockerfile run
  `pnpm install` without the BuildKit cache mount
  `--mount=type=cache,id=pnpm,target=/pnpm/store`. Railway rejects a cache mount
  unless its id is written literally as `s/<service-id>-<path>`.
- `tests/delivery/dockerfile.test.ts` reads the Dockerfile and fails when any
  `--mount=` option declares `type=cache`. It runs in `pnpm test` and therefore
  in CI.
- ADR-0005 records hosting on Railway and Supabase, `TRUST_PROXY_HOPS=1`, how
  migrations are applied, how the ERP synchronization is scheduled, the
  international data transfer, and the free-plan limits.
- `docs/architecture.md`, the header comment of `.github/workflows/ci.yml`, the
  `TRUST_PROXY_HOPS` comment in `.env.example`, and the project context in
  `openspec/config.yaml` no longer describe a Vercel deployment.

## Resulting behavior

- The API serves the same HTTP contract from the same `migration` and `runtime`
  targets.
- A builder that rejects BuildKit cache mounts, such as Railway's, can build the
  image.
- A cache mount added back to the Dockerfile fails `pnpm test`.

## Impact

- **API/OpenAPI:** no change; `openapi.json` is unchanged.
- **Database:** no migration.
- **Builds:** container builds download dependencies on every run, because the
  pnpm store cache is gone.
- **Operations:** the Railway service needs these variables:
  `NODE_ENV=production`, `PORT=3001`, `TRUST_PROXY_HOPS=1`, `DATABASE_URL` (the
  Supabase session pooler on port 5432), `CORS_ORIGINS`, `SESSION_TTL_HOURS`, and
  `LOG_LEVEL`.
- **Privacy:** hosting in the United States is an international transfer under
  the LGPD; ADR-0005 records it.
- **Risk:** low. The image keeps its stages, user, port, health check, and
  command.

## Validations executed

The gates ran locally on Node.js v24.12.0; CI uses Node.js 22.23.2.

- Red, `pnpm exec vitest run tests/delivery/dockerfile.test.ts`:
  `Tests  1 failed (1)`, with
  `AssertionError: expected '# syntax=docker/dockerfile:1.7\nFROM …' not to match /--mount=\S*type=cache/`.
- Green, the same command after the Dockerfile change: `Tests  1 passed (1)`.
- Refactor, the same command with no structural change: `Tests  1 passed (1)`.
- `pnpm format:check`: `All matched files use Prettier code style!`
- `pnpm verify`, with typecheck, lint, unit tests, architecture tests, OpenSpec,
  OpenAPI, and skills:
  - unit tests: `Test Files  17 passed (17)` and `Tests  100 passed (100)`;
  - architecture: `Tests  3 passed (3)`;
  - `openspec validate --all --strict`: `Totals: 3 passed, 0 failed (3 items)`;
  - `check-openapi` and `check-agent-skills` passed;
  - exit code 0.
- `pnpm test:coverage`: `Tests  100 passed (100)`; all files at 95.94%
  statements, 90.62% branches, 94.59% functions, and 96.45% lines.
- `pnpm build`: exit code 0.
- `pnpm test:container`:
  - the first run built both images without cache mounts, then stopped with
    `network node-boilerplate-smoke not found` while Docker Desktop was still
    starting;
  - the second run applied `20261124000000_add_user_authentication` and
    `20261125000000_add_login_attempts` and printed
    `Production container smoke test passed.`
- `openspec validate railway-delivery --strict`:
  `Change 'railway-delivery' is valid`.
- `pnpm test:integration`: Not applicable, because no database behavior changed.

After the archive on 2026-11-30, confirmed by Antonio: `openspec validate --specs --strict`
reported `Totals: 6 passed, 0 failed (6 items)`.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-11-30-railway-delivery/proposal.md)
- Specifications: Not applicable. The change sets `skip_specs: true` because no
  spec-level behavior changes.
- [Design](../../openspec/changes/archive/2026-11-30-railway-delivery/design.md)
- [Tasks](../../openspec/changes/archive/2026-11-30-railway-delivery/tasks.md)
- [ADR-0005: Hosting on Railway and Supabase](../adr/0005-hosting-on-railway-and-supabase.md)

## Usage

1. Before each release to `main`, run `pnpm db:migrate:deploy` from the release
   commit against the Supabase session pooler.
2. Merge the release. Railway builds the Dockerfile and deploys it when
   `/health/ready` passes.
3. After the first deploy, run the proxy check in ADR-0005:
   - make twenty failed sign-ins from one network, each with a different email;
   - then sign in successfully from a second network.

## Implementation notes

The `# syntax=docker/dockerfile:1.7` directive stays. Without cache mounts it is
no longer required, but it still pins the Dockerfile frontend.

The hosting ADR is numbered 0005: the open S1-05 pull request already holds
ADR-0003 (ERP integration boundaries) and ADR-0004 (seller assignment history),
so either pull request can merge first without two ADRs sharing a number.
