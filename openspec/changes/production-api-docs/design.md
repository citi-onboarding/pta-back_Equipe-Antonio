## Context

See proposal.md - Why. The application factory registers `/openapi.json` and the Swagger UI at `/docs` unconditionally, before the `/api/v1` routers and the not-found handler. The environment schema already exposes `NODE_ENV` (`development`, `test`, `production`), and the `runtime` target of the Dockerfile sets `NODE_ENV=production`, which is the image Railway runs. Requirements are in `specs/backend-foundation/spec.md`.

## Goals / Non-Goals

**Goals:**

- In production, the two paths fall through to the existing not-found handler, so their answer is indistinguishable from any other unknown path.
- Keep every existing test that reads `/openapi.json` unchanged: they build the app with `NODE_ENV=test`.

**Non-Goals:**

- Removing `swagger-ui-express` from the runtime image or tree-shaking the contract out of the build.
- Changing the committed `openapi.json` or the `pnpm openapi:generate` / `pnpm verify` contract check.

## Decisions

- **Register the routes only when `NODE_ENV !== "production"`.** The factory already branches on `NODE_ENV` for the rate limiter, so the decision stays in `src/app/create-app.ts`, the only place that wires HTTP routes. Alternatives: an `API_DOCS_ENABLED` variable (rejected by the manager: one more setting to validate, and it can be left on by mistake); answering `403` or requiring a session (rejected: it confirms the path exists and keeps the contract one stolen token away).
- **Reuse the not-found handler instead of a dedicated `404`.** Skipping registration lets the request reach `notFoundHandler`, which already returns RFC 9457 Problem Details. No new code path, and no difference an attacker could probe.
- **Tests build the app with a production environment double.** The new tests copy the shared test `environment` with `NODE_ENV: "production"` and a `TRUST_PROXY_HOPS` value, and call `createApp` with the existing database double. The rate limiter turns on in that app; the tests send a handful of requests, far below its limit of 100 per minute.
- **The container smoke test checks the closed paths.** `pnpm test:container` runs the `runtime` image, which sets `NODE_ENV=production`, and used to require `200` from `/openapi.json` and `/docs/`. It now requires `200` from the health checks and `404` from both documentation paths, so the delivered image proves the production behavior end to end.
- **ADR for the portal hosting, not an edit to ADR-0005.** ADR-0005 is accepted and records the portal on Railway. A new, short ADR supersedes only that sentence and links to ADR-0005 of `pta-web`, which records Vercel. ADR-0005 keeps its status, because the rest of it (API on Railway, Supabase, releases from `main`) still holds.

## Risks / Trade-offs

- [The web team or a reviewer can no longer read the live contract] → They read it locally with `pnpm dev`, or the committed `openapi.json` in the repository, which `pnpm verify` keeps in sync.
- [A deploy with the wrong `NODE_ENV` reopens the routes] → The `runtime` Dockerfile target fixes `NODE_ENV=production`, and the check after each Railway deploy requests both paths and expects `404`.
- [Closing the docs is mistaken for access control] → The proposal states it is not. Sessions, CORS, and throttling remain the protection of `/api/v1`.

## Migration Plan

Ships with the next back release from `develop` to `main`. No data or configuration step. Rollback is the previous Railway deployment; it only reopens the documentation.
