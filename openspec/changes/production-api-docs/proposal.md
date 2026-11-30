## Why

The API is about to go live on Railway, and today it serves the Swagger UI at `/docs` and the full OpenAPI contract at `/openapi.json` to anyone, in every environment. In production that hands out a map of every route, parameter, and error shape, including the authentication and ERP synchronization routes, to people who have no account. It must close before the first deploy.

## What Changes

- When `NODE_ENV` is `production`, `GET /docs` and `GET /openapi.json` respond `404` with the same RFC 9457 Problem Details as any unknown path. There is no switch to reopen them: the manager chose to close them for good in production.
- In `development` and `test`, both routes stay open exactly as today, so local work, the existing contract tests, and the web team's reading of the contract keep working.
- The `TRUST_PROXY_HOPS` startup error in `src/shared/config/env.ts` says "such as 1 on Vercel". It changes to Railway, where the API runs (ADR-0005).
- A short ADR records that the portal (`pta-web`) is served from Vercel, not Railway as ADR-0005 states, and points to ADR-0005 of the web repository. ADR-0005 stays as accepted and is not rewritten.
- Out of scope: an `API_DOCS_ENABLED` variable or any other way to reopen the documentation in production; authentication on `/docs`; publishing the contract somewhere else; any change to the routes under `/api/v1`, their schemas, or the generated contract; Railway or Supabase configuration.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `backend-foundation`: the "Executable HTTP contract" area gains a requirement that the published contract and its documentation UI are not served in production.

## Impact

- **API** — No change to any `/api/v1` route or to the content of the contract. Only the availability of `/docs` and `/openapi.json` depends on the environment.
- **Database** — No migration.
- **Security** — Reduces what an anonymous visitor learns about the API in production. It is not access control: the routes stay protected by sessions, CORS, and throttling as today.
- **Business** — No effect on users of the portal or the app. Developers read the contract locally (`pnpm dev`) instead of on the live API.
- **Observability** — No change. Requests to the closed routes are logged like any other `404`.
- **Operations** — The check after the first Railway deploy includes `/docs` and `/openapi.json` answering `404`.
- **Documentation** — The new ADR and its index row, the `env.ts` message, the change summary in `docs/changes/`, and the README if it points to `/docs` on a deployed environment.
