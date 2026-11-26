# Architecture

## Dependency direction

`src/app → src/modules → src/shared`

The app layer owns HTTP composition and dependency wiring. A module owns one business capability and may import itself and shared infrastructure. Shared code owns generic configuration, database, HTTP, logging, and test utilities. ESLint and versioned fixtures enforce these rules.

## Module anatomy

The example demonstrates the expected roles without requiring every module to contain every file:

- schemas define executable request and response contracts;
- routers translate HTTP into service calls;
- services implement use cases and domain errors;
- repositories isolate Prisma queries;
- OpenAPI registration reuses the schemas;
- tests prove scenarios at the lowest useful layer.

Modules do not call one another directly. Cross-capability workflows are composed in `src/app` or through an explicit application service owned by the composition layer.

## HTTP boundaries

Invalid input produces RFC 9457 Problem Details. Expected domain failures use `HttpProblem`; unexpected failures are logged internally and returned as a generic `500`. Request IDs flow in `x-request-id` and are generated when absent.

## Database lifecycle

Prisma Client is constructed with the PostgreSQL driver adapter. Migrations are immutable after deployment. Liveness does not query dependencies; readiness runs a real database query. Shutdown closes the HTTP server before disconnecting Prisma.

## Authentication and authorization

`src/app` mounts the sign-in router first and then the authentication middleware on `/api/v1`, so every later API route requires a live bearer session. Operational routes and allowed cross-origin preflight stay public. The middleware exposes the current user through `response.locals.authenticatedUser`; other modules restrict roles with `src/shared/http/require-role.ts` and never import the auth module. Sessions and sign-in throttling live in PostgreSQL so every API instance shares them. See [ADR-0001](adr/0001-session-strategy.md) and [ADR-0002](adr/0002-sign-in-throttling-strategy.md).

`TRUST_PROXY_HOPS` sets Express `trust proxy`. It defaults to `0` in development and test. Production startup fails when it is absent or empty, so each deployment declares it: `0` for direct connections and `1` behind Railway's edge, where the API is hosted. See [ADR-0003](adr/0003-hosting-on-railway-and-supabase.md).

## Optional capabilities

Redis, object storage, email, queues, and observability vendors remain outside the core. Introduce them behind shared adapters only after a product defines security, failure, and ownership requirements.
