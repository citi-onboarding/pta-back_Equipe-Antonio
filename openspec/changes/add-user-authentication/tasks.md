## 1. SDD

- [x] 1.1 Define the user authentication capability, HTTP contract, and session design for S1-01.
- [x] 1.2 Record the response format approved for alignment with Kaio and Alam.
- [x] 1.3 Record the outcome of the alignment with Kaio and Alam. The response format was confirmed without changes.

## 2. Red

- [x] 2.1 Write environment tests for the eight-hour default, a valid override, and invalid values of `SESSION_TTL_HOURS`. The focused Vitest run on Node.js 22 reported 7 expected failures and 3 passes because the environment parser ignored the setting.
- [x] 2.2 Write unit tests for salted password hashing and verification, session creation and renewal, expiry at the deadline, and sign-out. The focused password test run on Node.js 22 reported three expected failures at the assertion that the password module exists.
- [x] 2.3 Write HTTP tests for login validation, equivalent invalid-credential responses, current-user and logout responses, bearer authentication, and allowed and denied roles. The login validation run reported three expected failures (expected HTTP 400, received HTTP 404) and four passing existing tests.
- [x] 2.4 Write PostgreSQL integration tests for the additive migration, unique identities, digest-only session storage, current role lookup, and concurrent renewal and revocation. The focused migration run on Node.js 22 and PostgreSQL 17 reached all three assertions and failed because the role enum, email index, and session foreign key were absent.
- [x] 2.5 Run the narrowest test for each slice and record the expected failure before implementing it.
- [x] 2.6 Run the login credential and session creation tests against disposable PostgreSQL. The two new tests received HTTP 404 in place of HTTP 200 and 401. All three migration assertions passed.
- [x] 2.7 Exercise current-user lookup, idle renewal, bearer rejection, and logout against disposable PostgreSQL. The six new tests received HTTP 404 because the routes were absent. The five existing tests passed.
- [x] 2.8 Exercise a manager-only route using a persisted session and the current database role. The focused test received HTTP 204 instead of HTTP 403 for a seller because the role guard was absent.
- [x] 2.9 Check the served OpenAPI document for the authentication routes, response media types, and bearer security. The focused test failed because the document had no authentication paths or security scheme.
- [x] 2.10 Verify that request logs omit query strings and directly test both session expiry boundaries. The log test reproduced the raw query string. Both focused PostgreSQL boundary tests passed against the existing session behavior.

## 3. Green

- [x] 3.1 Validate `SESSION_TTL_HOURS`. The focused Vitest run on Node.js 22 passed all 10 environment tests.
- [x] 3.2 Add the role enum and the `users` and `sessions` tables. Generate the Prisma client and implement persistence and session policy through injected dependencies.
- [x] 3.3 Wire the auth schemas, routes, and server-side role guard. Generate OpenAPI from the executable contract.
- [x] 3.4 Run the corresponding narrow tests and record the passing results for each slice.
- [x] 3.5 Add the shared password helper after its Red tests. The focused Vitest run on Node.js 22 passed all three password tests.
- [x] 3.6 Apply the additive authentication migration to a disposable PostgreSQL 17 database and generate the Prisma client. The focused integration run passed all three migration assertions.
- [x] 3.7 Validate malformed login requests through the Express router. The focused Vitest run on Node.js 22 passed all seven app tests.
- [x] 3.8 Verify login credentials, persist token digests, and validate successful responses. The focused PostgreSQL integration run passed all five tests.
- [x] 3.9 Implement current-user lookup, conditional session renewal, and revocation of the current session. The focused PostgreSQL integration run passed all 11 tests.
- [x] 3.10 Add the shared role guard. A focused PostgreSQL integration test verified that sellers receive HTTP 403 and the current database role authorizes managers.
- [x] 3.11 Register the authentication operations and generate OpenAPI from the runtime Zod schemas. All 13 focused tests passed and the generated document matched the runtime contract.
- [x] 3.12 Serialize only the request path in logs. The focused HTTP regression and both session boundary tests passed.

## 4. Refactor

- [x] 4.1 Review the auth boundaries, error mapping, and session state transitions. Apply any behavior-preserving changes and rerun the affected tests.
- [x] 4.2 Review the session idle timeout configuration against the existing environment schema conventions. On Node.js 22, the focused Vitest runs passed all 10 environment tests and all 4 Express app tests.
- [x] 4.3 Replace the password tests' temporary module loader with a direct import. The focused Vitest run on Node.js 22 passed all three password tests.
- [x] 4.4 Compare the migration with SQL derived from the Prisma schema and review the database check for lowercase email addresses. The focused PostgreSQL 17 integration run passed all three assertions.
- [x] 4.5 Review the login request schema, router, and Express composition. The focused Vitest run on Node.js 22 passed all seven app tests.
- [x] 4.6 Review the login router, service, and repository boundaries and verify that the response exposes only the token and public user fields. The focused PostgreSQL integration run passed all five tests.
- [x] 4.7 Review bearer header parsing and the conditional writes for renewal and revocation. The focused PostgreSQL integration run passed all 11 tests.
- [x] 4.8 Replace the role guard test's conditional loader with a direct import. The PostgreSQL integration run passed all 12 tests.
- [x] 4.9 Review OpenAPI composition and runtime schema reuse. All 13 focused tests passed and the generated contract matched the application contract.

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm build`, `pnpm test:integration`, `pnpm test:container`, and strict OpenSpec validation.
- [x] 5.2 Write `docs/adr/0001-session-strategy.md` and update the ADR index. Record verification in the change summary.
- [x] 5.3 Prepare the PR for develop. Kaio reviewed the branch; review follow-ups are tracked in sections 6 to 10.

## 6. SDD (review follow-up)

- [x] 6.1 Record the review outcome: two-hour idle window, authentication for every `/api/v1` route except sign-in, sign-in throttling, trusted proxy configuration, and CI coverage of the integration suite. The proposal, capability deltas, and design record these decisions.
- [x] 6.2 Update the proposal, specifications, design, and tasks, and pass strict OpenSpec validation. `pnpm spec:validate` reported `2 passed, 0 failed (2 items)`.

## 7. Red

- [x] 7.1 Write environment tests for the two-hour default and for `TRUST_PROXY_HOPS`.
- [x] 7.2 Write unit tests for the authentication middleware.
- [x] 7.3 Write unit tests for sign-in throttling in the authentication service.
- [x] 7.4 Write router tests for the `429` response and the `Retry-After` header.
- [x] 7.5 Write application tests for default authentication under `/api/v1`, public operational routes, and cross-origin preflight.
- [x] 7.6 Replace the hand-built role guard chain in the integration suite with the production chain, and cover role removal, renewal from a protected route, deleted users, unknown authenticated paths, and the two-hour window.
- [x] 7.7 Write PostgreSQL integration tests for the throttling migration, limits, digests, concurrency, cleanup, the first counted attempt after a successful sign-in, trusted proxy handling, and safe logging.
- [x] 7.8 Run each test file and record the expected failures, and the tests that pass because they characterize existing behavior.

Red evidence from isolated runs on Node.js 22.23.5:

- `pnpm exec vitest run --config vitest.integration.config.ts src/modules/auth/auth-migration.integration.test.ts` — `Tests  2 failed  /  16 passed (18)`.
- `pnpm exec vitest run --config vitest.integration.config.ts src/modules/auth/auth-throttling.integration.test.ts` — `Tests  7 failed  /  1 passed (8)`.
- `pnpm exec vitest run src/modules/auth/auth.middleware.test.ts` — `Tests  7 failed (7)`.
- `pnpm exec vitest run src/modules/auth/auth.router.test.ts` — `Tests  2 failed (2)`.
- `pnpm exec vitest run src/modules/auth/auth.service.test.ts` — `Tests  6 failed  /  1 passed (7)`.
- `pnpm exec vitest run src/app/create-app.test.ts` — `Tests  2 failed  /  13 passed (15)`.
- `pnpm exec vitest run src/shared/config/env.test.ts` — `Tests  6 failed  /  9 passed (15)`.

The address-limit service test initially timed out during password verification. With a 30-second timeout it reached the throttling assertion. Public routes, preflight, the injected session lifetime, deleted-user rejection, and expired logout already passed. The one-hop proxy case also passed before throttling existed. Its zero-hop counterpart failed.

## 8. Green

- [x] 8.1 Default `SESSION_TTL_HOURS` to two hours and add `TRUST_PROXY_HOPS`.
- [x] 8.2 Add the authentication middleware and require it for every `/api/v1` route except sign-in.
- [x] 8.3 Add the `login_attempts` migration, the repository operations, and the throttling policy.
- [x] 8.4 Map throttling to `429` with `Retry-After`, log it safely, and regenerate OpenAPI.
- [x] 8.5 Run the narrow tests for each slice and record the passing results.

Green evidence from isolated runs on Node.js 22.23.5:

- `pnpm exec vitest run --config vitest.integration.config.ts src/modules/auth/auth-migration.integration.test.ts` — `18 passed (18)`.
- `pnpm exec vitest run --config vitest.integration.config.ts src/modules/auth/auth-throttling.integration.test.ts` — `8 passed (8)`.
- `pnpm exec vitest run src/modules/auth/auth.middleware.test.ts` — `7 passed (7)`.
- `pnpm exec vitest run src/modules/auth/auth.router.test.ts` — `2 passed (2)`.
- `pnpm exec vitest run src/modules/auth/auth.service.test.ts` — `7 passed (7)`.
- `pnpm exec vitest run src/app/create-app.test.ts` — `15 passed (15)`.
- `pnpm exec vitest run src/shared/config/env.test.ts` — `15 passed (15)`.

The final runs include the test logger, explicit Express handler types, a transaction-aware repository double, longer timeouts for real password verification, and a cleanup fixture whose email and address windows expire together. Typecheck, lint, formatting, and the generated OpenAPI check passed. The additive SQL matches the Prisma schema diff with the additional nonnegative count constraint.

## 9. Refactor

- [x] 9.1 Replace temporary module loaders with direct imports.
- [x] 9.2 Review the module boundaries, naming, and SQL, and rerun the affected tests.

Refactor evidence from Node.js 22.23.5:

- `pnpm exec vitest run --config vitest.integration.config.ts src/modules/auth/auth-migration.integration.test.ts` — `Tests  18 passed (18)`.
- `pnpm exec vitest run src/modules/auth/auth.middleware.test.ts` — `Tests  7 passed (7)`.
- `pnpm exec vitest run src/modules/auth/auth.router.test.ts` — `Tests  2 passed (2)`.
- `pnpm verify` passed typecheck, lint, 89 tests in 15 files, 3 architecture tests, both strict OpenSpec items, OpenAPI synchronization, and skill discovery.

## 10. Consolidation

- [x] 10.1 Run the integration suite and coverage in CI, and include `src/modules` in the coverage scope. `ci.yml` runs `pnpm test:coverage`, and `integration.yml` runs `pnpm test:integration` when code changes. On Node.js 22.23.5, `pnpm test:coverage` passed 91 tests in 15 files with 95.8% statements, 90% branches, 94.28% functions, and 96.32% lines.
- [x] 10.2 Update ADR-0001, add ADR-0002, update the change summary and the architecture guide, and accept both ADRs. ADR-0001 now records the two-hour default and protection by default. ADR-0002 records PostgreSQL sign-in throttling and trusted proxy hops. Both are accepted in the ADR index.
- [x] 10.3 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm build`, `pnpm test:integration`, `pnpm test:container`, and strict OpenSpec validation. On Node.js 22.23.5 all gates passed: 91 unit tests, 26 integration tests, the container smoke test, and `Totals: 2 passed, 0 failed (2 items)`. The change summary records each result.
- [x] 10.4 Update the pull request description. The description now also covers the second review: password verification outside the counter transaction and the required production `TRUST_PROXY_HOPS`, with their Red, Green, Refactor, and verification evidence.

## 11. SDD (second review follow-up)

- [x] 11.1 Record the second review outcome: verify the password outside the counter transaction, and require `TRUST_PROXY_HOPS` in production. The capability deltas add the concurrent same-address scenario and the production proxy scenarios, and the design records both decisions.

## 12. Red

- [x] 12.1 Write a service unit test proving that password verification runs outside any repository transaction.
- [x] 12.2 Write a PostgreSQL integration test that sends twenty concurrent sign-ins from one address, with registered and unknown emails, and accepts only `200`, `401`, and `429`.
- [x] 12.3 Write environment tests that require `TRUST_PROXY_HOPS` in production, accept `0` and `1` there, and keep the zero default in development and test.
- [x] 12.4 Run each test file and record the expected failures.

Red evidence from isolated runs on Node.js 22.23.5 and PostgreSQL 17:

- `pnpm exec vitest run src/modules/auth/auth.service.test.ts` — `Tests  1 failed  /  9 passed (10)`. Password verification ran inside the transaction in all three attempts: `expected [ true, true, true ] to deeply equal [ false, false, false ]`.
- `pnpm exec vitest run --config vitest.integration.config.ts src/modules/auth/auth-throttling.integration.test.ts` — `Tests  1 failed  /  8 passed (9)`. One of the twenty simultaneous sign-ins returned `500`.
- `pnpm exec vitest run src/shared/config/env.test.ts` — `Tests  2 failed  /  18 passed (20)`. A production environment without `TRUST_PROXY_HOPS`, absent or empty, did not throw.

## 13. Green

- [x] 13.1 Split sign-in into a short transaction that reserves both attempts, password verification outside any transaction, and a short transaction that records a successful sign-in.
- [x] 13.2 Reject a production environment without `TRUST_PROXY_HOPS`, and declare `TRUST_PROXY_HOPS=0` in `docker-compose.yml` and the container smoke test.
- [x] 13.3 Run the narrow tests and record the passing results.

Green evidence from isolated runs on Node.js 22.23.5 and PostgreSQL 17:

- `pnpm exec vitest run --exclude '**/*.integration.test.ts' src/modules/auth` — `Tests  19 passed (19)`.
- `pnpm exec vitest run --config vitest.integration.config.ts src/modules/auth` — `Tests  27 passed (27)`. Three further runs of `auth-throttling.integration.test.ts` each reported `Tests  9 passed (9)`, including the ten simultaneous attempts for one email and the twenty simultaneous sign-ins from one address.
- `pnpm exec vitest run src/shared/config/env.test.ts` — `Tests  20 passed (20)`.

## 14. Refactor

- [x] 14.1 Review the repository and service boundaries and the environment parser, and rerun the affected tests.

Refactor evidence from Node.js 22.23.5 and PostgreSQL 17. The throttle evaluation moved into a private `findThrottle` helper so `login` reads as reserve, verify, and record. The repository and the environment parser needed no change.

- `pnpm exec vitest run --exclude '**/*.integration.test.ts' src/modules/auth src/shared/config` — `Tests  39 passed (39)`.
- `pnpm exec vitest run --config vitest.integration.config.ts src/modules/auth` — `Tests  27 passed (27)`.

## 15. Consolidation

- [x] 15.1 Update ADR-0002, the change summary, the architecture guide, and `.env.example`.
- [x] 15.2 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm build`, `pnpm test:integration`, `pnpm test:container`, and strict OpenSpec validation. On Node.js 22.23.5 all gates passed: 97 unit tests in 15 files, 27 integration tests, the container smoke test with `TRUST_PROXY_HOPS=0`, and `Totals: 2 passed, 0 failed (2 items)`. Without `TRUST_PROXY_HOPS`, the smoke image refused to start with `TRUST_PROXY_HOPS is required in production.` The change summary records each result.
