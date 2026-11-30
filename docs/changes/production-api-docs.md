---
change_id: production-api-docs
date: 2026-11-30
status: in-progress
owners: [AntonioNetoG]
tags: [security, deployment, openapi]
related_adrs: [ADR-0009]
openspec_change: openspec/changes/archive/2026-11-30-production-api-docs/
---

# API documentation closed in production

## Objective

Stop handing the full API contract and the Swagger UI to anonymous visitors
once the API goes live on Railway, and fix two leftovers that still describe
Vercel as the host of the back end.

## Change made

- `src/app/create-app.ts` registers `GET /openapi.json` and the Swagger UI at
  `/docs` only when `NODE_ENV` is not `production`. In production, requests to
  both paths reach the existing not-found handler. There is no setting to
  reopen them: the manager chose to close them for good in production.
- The `TRUST_PROXY_HOPS` startup error in `src/shared/config/env.ts` names
  Railway, not Vercel, as the example host.
- ADR-0009 records that the portal is hosted on Vercel, replacing only the
  portal sentence of ADR-0005.
- The README endpoint table states that `/openapi.json` and `/docs` are not
  served in production.
- The production container smoke test (`scripts/test-container.mjs`) expects
  `404` from `/openapi.json` and `/docs/`, and `200` from both health checks.

## Resulting behavior

- With `NODE_ENV=production`, `GET /openapi.json` and `GET /docs/` answer `404`
  with RFC 9457 Problem Details, the same answer as any unknown path. The body
  contains neither the contract nor the documentation page.
- With `NODE_ENV=development` or `test`, both paths answer as before.
- Health checks and `/api/v1` routes are unchanged in every environment.
- Starting in production without `TRUST_PROXY_HOPS` fails with a message that
  cites "1 on Railway".

## Impact

- **API:** no change to any `/api/v1` route, schema, or the committed
  `openapi.json`.
- **Security:** an anonymous visitor no longer gets a map of every route in
  production. This is not access control: sessions, CORS, and throttling still
  protect `/api/v1`.
- **Web team:** reads the contract locally with `pnpm dev` or in the committed
  `openapi.json`.
- **Operations:** the check after each Railway deploy requests both paths and
  expects `404`.
- **Database:** no migration.

## Validations executed

Run on 2026-11-30, on branch `chore/s1-deploy-api-docs`:

- `pnpm format:check`: passed.
- `pnpm verify`: passed. Typecheck, lint, 451 unit and HTTP tests, 3
  architecture tests, `openspec validate --all --strict` (9 of 9), the OpenAPI
  check, and the skills check.
- `pnpm test:coverage`: passed, with 96.26% of statements, 94.13% of branches,
  95.78% of functions, and 97.37% of lines.
- `pnpm build`: passed.
- `pnpm test:container`: passed. The production image answers `200` on
  `/health/live` and `/health/ready`, and `404` on `/openapi.json` and `/docs/`.
- `openspec validate production-api-docs --strict`: passed before the archive.
- After the archive on 2026-11-30, confirmed by Antonio after the merge of #13:
  `openspec validate --specs --strict` passed.
- `pnpm test:integration`: not applicable, because no database behavior changed.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-11-30-production-api-docs/proposal.md)
- [Design](../../openspec/changes/archive/2026-11-30-production-api-docs/design.md)
- [Spec delta: backend-foundation](../../openspec/changes/archive/2026-11-30-production-api-docs/specs/backend-foundation/spec.md)
- [Tasks](../../openspec/changes/archive/2026-11-30-production-api-docs/tasks.md)
- Consolidated specification: [backend-foundation](../../openspec/specs/backend-foundation/spec.md)
- [ADR-0009: The portal is hosted on Vercel, not Railway](../adr/0009-portal-hosting-moves-to-vercel.md)
- [ADR-0005: Hosting on Railway and Supabase](../adr/0005-hosting-on-railway-and-supabase.md)

## Usage

- Locally: `pnpm dev`, then open `http://localhost:3001/docs`.
- After a Railway deploy: `curl -i https://<api>/docs/` and
  `curl -i https://<api>/openapi.json` must both answer `404`.

## Implementation notes

- The decision depends on `NODE_ENV=production`, which the `runtime` target of
  the Dockerfile sets. A deploy with another `NODE_ENV` would reopen the paths;
  the post-deploy check catches it.
- `swagger-ui-express` stays in the runtime image. Removing it from production
  builds was out of scope.
