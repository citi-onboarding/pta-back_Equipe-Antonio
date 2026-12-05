# S2-04 TDD evidence

## ERP transport and absolute deadline

Four new cases failed on `3042895`. The two submission reads leaked raw
transport errors and could retry after the injected clock passed the deadline.
After the changes, the client and synchronization suites passed 141 tests.
Typecheck, targeted lint and the TypeScript build exited 0.

Base: `df80dba` on the S2-02 branch. Commands used Node.js 22.23.5.

## ERP client Red

```sh
node node_modules/vitest/vitest.mjs run src/shared/erp/erp-client.test.ts -t 'order submission:' --reporter=dot
```

Exit code 1. Representative assertion messages and the Vitest summary:

```text
AssertionError: expected { …(3) } to have property "getCustomer" with value Any<Function>
AssertionError: expected { …(3) } to have property "listCustomerReceivables" with value Any<Function>
 Test Files  1 failed (1)
      Tests  17 failed | 72 skipped (89)
```

These assertions establish that both required public reads are absent on the base.
The existing ERP client tests pass independently:

```sh
node node_modules/vitest/vitest.mjs run src/shared/erp/erp-client.test.ts -t '^(?!.*order submission:)'
```

```text
 Test Files  1 passed (1)
      Tests  72 passed | 17 skipped (89)
```

## ERP client Green

```sh
node node_modules/vitest/vitest.mjs run src/shared/erp/erp-client.test.ts -t 'order submission:' --reporter=dot
```

```text
 Test Files  1 passed (1)
      Tests  17 passed | 72 skipped (89)
```

The existing shared client and synchronization unit tests also passed with the new reads:

```sh
node node_modules/vitest/vitest.mjs run src/shared/erp/erp-client.test.ts src/modules/erp-sync/erp-sync.service.test.ts
```

```text
 Test Files  2 passed (2)
      Tests  136 passed (136)
```

## ERP client Refactor

```sh
node node_modules/vitest/vitest.mjs run src/shared/erp/erp-client.test.ts -t 'order submission:' --reporter=dot
node node_modules/vitest/vitest.mjs run src/shared/erp/erp-client.test.ts src/modules/erp-sync/erp-sync.service.test.ts
```

```text
 Test Files  1 passed (1)
      Tests  17 passed | 72 skipped (89)

 Test Files  2 passed (2)
      Tests  136 passed (136)
```

The expected customer 404 is named at the call site. Tests call the public
methods directly. HTTP and retry behavior is unchanged.

## Submission route and OpenAPI Red

```sh
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.router.test.ts -t 'orders router POST /:id/submit' --reporter=dot
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.openapi.test.ts -t 'order submission' --reporter=dot
```

Both commands returned exit code 1. The router command needed localhost
access for Supertest. Representative assertions and summaries:

```text
AssertionError: expected 404 to be 202 // Object.is equality
AssertionError: expected 'text/html' to be 'application/problem+json' // Object.is equality
 Test Files  1 failed (1)
      Tests  18 failed | 52 skipped (70)

AssertionError: expected undefined to deeply equal [ { sessionScheme: [] } ]
 Test Files  1 failed (1)
      Tests  2 failed | 6 skipped (8)
```

The failure matches the absence of the submission route and its OpenAPI
operation. The existing route and contract tests pass independently:

```sh
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.router.test.ts -t '^(?!.*orders router POST /:id/submit)'
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.openapi.test.ts -t '^(?!.*order submission)'
```

```text
 Test Files  1 passed (1)
      Tests  52 passed | 18 skipped (70)

 Test Files  1 passed (1)
      Tests  6 passed | 2 skipped (8)
```

## Submission route and OpenAPI Green

Before registering the route, the additional fallback test
(`-t 'when order submission is not configured'`) failed with
`AssertionError: expected 404 to be 503 // Object.is equality`.

```sh
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.router.test.ts -t 'orders router POST /:id/submit' --reporter=dot
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.openapi.test.ts -t 'order submission' --reporter=dot
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.router.test.ts src/modules/orders/orders.openapi.test.ts src/modules/orders/orders.service.test.ts
```

```text
 Test Files  1 passed (1)
      Tests  19 passed | 52 skipped (71)

 Test Files  1 passed (1)
      Tests  2 passed | 6 skipped (8)

 Test Files  3 passed (3)
      Tests  130 passed (130)
```

`node --import tsx scripts/generate-openapi.ts` and
`node --import tsx scripts/check-openapi.ts` both exited 0. The configured-route
tests use a service double. Without the submission use case, the route returns a
safe 503. Production composition and PostgreSQL tests remain pending.

## Submission route and OpenAPI Refactor

```sh
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.router.test.ts src/modules/orders/orders.openapi.test.ts src/modules/orders/orders.service.test.ts
```

```text
 Test Files  3 passed (3)
      Tests  130 passed (130)
```

The order-not-draft problem identifier is shared by the service and the
OpenAPI schema. The router tests reuse the submit service type.

## Submission use-case Red

```sh
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.service.test.ts -t 'orders service submitOrder' --reporter=dot
```

Exit code 1. The assertions confirm that the public use case is absent:

```text
AssertionError: expected { …(3) } to have property "submitOrder" with value Any<Function>
 Test Files  1 failed (1)
      Tests  19 failed | 51 skipped (70)
```

The existing service cases pass independently:

```sh
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.service.test.ts -t '^(?!.*orders service submitOrder)'
```

```text
 Test Files  1 passed (1)
      Tests  51 passed | 19 skipped (70)
```

## Submission use-case Green

```sh
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.service.test.ts -t 'orders service submitOrder' --reporter=dot
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.router.test.ts src/modules/orders/orders.openapi.test.ts src/modules/orders/orders.service.test.ts src/shared/erp/erp-client.test.ts src/modules/erp-sync/erp-sync.service.test.ts
```

```text
 Test Files  1 passed (1)
      Tests  19 passed | 51 skipped (70)

 Test Files  5 passed (5)
      Tests  285 passed (285)
```

The repository and sender are test doubles in the use-case cases. The
PostgreSQL transition, production dependency composition and integration
coverage remain pending.

## Submission use-case Refactor

```sh
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.service.test.ts -t 'orders service submitOrder' --reporter=dot
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.router.test.ts src/modules/orders/orders.openapi.test.ts src/modules/orders/orders.service.test.ts src/shared/erp/erp-client.test.ts src/modules/erp-sync/erp-sync.service.test.ts
```

```text
 Test Files  1 passed (1)
      Tests  19 passed | 51 skipped (70)

 Test Files  5 passed (5)
      Tests  285 passed (285)
```

The quote decision now has its own helper. Unit tests call the public use case
directly with typed ports. The Docker daemon was unavailable for PostgreSQL
integration.

## Submission persistence and app Red

Docker Desktop was available on the retry. Testcontainers started PostgreSQL
17 and applied the repository migrations.

```sh
node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts src/modules/orders/orders.integration.test.ts -t 'submit persistence' --reporter=dot
node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts src/app/orders-access.integration.test.ts -t 'order submission composition' --reporter=dot
node node_modules/vitest/vitest.mjs run src/app/create-app.test.ts -t 'exposes the order price quote' --reporter=dot
```

Each command exited 1. Representative messages and test counts:

```text
Error: expected 409 "Conflict", got 503 "Service Unavailable"
AssertionError: expected [ 503, 503 ] to deeply equal [ 202, 409 ]
      Tests  8 failed | 43 skipped (51)

Error: expected 202 "Accepted", got 503 "Service Unavailable"
      Tests  1 failed | 5 skipped (6)

Error: expected "Access-Control-Expose-Headers" header field
      Tests  1 failed | 39 skipped (40)
```

The production repository has no submit transition yet, the app does not yet
compose the submission dependencies, and CORS does not expose the quote.

The two existing PostgreSQL order suites passed with the nine new Red cases
excluded: 48 passed, 9 skipped.

## Submission persistence and app Green

```sh
node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts src/modules/orders/orders.integration.test.ts src/app/orders-access.integration.test.ts
node node_modules/vitest/vitest.mjs run src/app/create-app.test.ts src/modules/orders/orders.router.test.ts src/modules/orders/orders.openapi.test.ts src/modules/orders/orders.service.test.ts src/shared/erp/erp-client.test.ts src/modules/erp-sync/erp-sync.service.test.ts
```

```text
 Test Files  2 passed (2)
      Tests  57 passed (57)

 Test Files  6 passed (6)
      Tests  325 passed (325)
```

The PostgreSQL tests verify the committed prices and audit state before handoff,
rollback upon a history insertion failure, and one handoff on a competing
submit. An injected sender and ERP transport exercise app composition. Browser
origins on the allowlist can read the price quote header.

## Submission persistence and app Refactor

```sh
node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts src/modules/orders/orders.integration.test.ts src/app/orders-access.integration.test.ts
node node_modules/vitest/vitest.mjs run src/app/create-app.test.ts src/modules/orders/orders.router.test.ts src/modules/orders/orders.openapi.test.ts src/modules/orders/orders.service.test.ts src/shared/erp/erp-client.test.ts src/modules/erp-sync/erp-sync.service.test.ts
```

```text
 Test Files  2 passed (2)
      Tests  57 passed (57)

 Test Files  6 passed (6)
      Tests  325 passed (325)
```

The locked snapshot check and the repricing write reuse one lookup by product
code and the same comparison for price and review flag.

## Gate 2 corrections Red

Gate 2 failed on local head `729759f` over S2-02 `ae422ae`. Before the
review, that head passed `pnpm verify` with 659 unit tests, 3 architecture
tests and 11 OpenSpec items. The build and 334 PostgreSQL integration tests
also passed. The coverage run exceeded the default 5-second timeout in
an authentication test, then passed with one worker and
`pnpm test:coverage --testTimeout=15000` (97.71% lines and 94.52% branches).

The new selections reproduced the duplicate-title acceptance, the incorrect
concurrent-draft problem type and the incomplete OpenAPI body-error contract:

```sh
node node_modules/vitest/vitest.mjs run src/shared/erp/erp-client.test.ts src/modules/orders/orders.openapi.test.ts -t 'order submission' --reporter=dot
node node_modules/vitest/vitest.mjs run src/app/create-app.test.ts -t 'cannot be read' --reporter=dot
node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts src/modules/orders/orders.integration.test.ts src/app/orders-access.integration.test.ts -t 'submit persistence|order submission composition' --reporter=dot
```

```text
AssertionError: promise resolved instead of rejecting the repeated title identifiers
OpenAPI omitted 413 and 415 and the 400 parser error variant
      Tests  3 failed | 18 passed | 79 skipped (100)

AssertionError: expected undefined to be defined
      Tests  1 failed | 10 passed | 40 skipped (51)

Error: expected 503 "Service Unavailable", got 202 "Accepted"
Expected order-submission-stale, received order-not-draft (draft and product races)
      Tests  3 failed | 45 passed | 49 skipped (97)
```

The added PostgreSQL cases also cover contrary local credit, exact credit
edges, eligibility combinations and finance notes, the Recife business date,
quote consent across sellers and orders, overflow, session and portfolio
validation, redacted upstream failures, repeated submission and sender
failure after commit.

## Gate 2 corrections Green

All three commands from the Red section returned exit code 0 after the fixes:

```text
 Test Files  2 passed (2)
      Tests  21 passed | 79 skipped (100)

 Test Files  1 passed (1)
      Tests  11 passed | 40 skipped (51)

 Test Files  2 passed (2)
      Tests  48 passed | 49 skipped (97)
```

The complete affected unit suites also passed:

```sh
node node_modules/vitest/vitest.mjs run src/shared/erp/erp-client.test.ts src/modules/orders/orders.openapi.test.ts src/modules/orders/orders.service.test.ts
```

```text
 Test Files  3 passed (3)
      Tests  174 passed (174)
```

The regenerated OpenAPI matched the executable contract. Typecheck,
targeted lint and strict validation of the OpenSpec change exited 0.

## Gate 2 corrections Refactor

The request validation middleware and submission OpenAPI reuse the same
validation problem type. The contract stayed unchanged after the extraction.

## Gate 2 round 2 findings — Red

```sh
node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts src/app/orders-access.integration.test.ts src/modules/orders/orders.integration.test.ts -t 'unsupported submission media|concurrent product update' --reporter=dot
```

Exit code 1. Three tests failed and 97 were skipped. The unsupported media
request returned 202, made two ERP reads and handed off the order once. The two
concurrent price updates returned `order-prices-changed` and
`order-submit-blocked` instead of `order-submission-stale`.

## Gate 2 round 2 findings — Green

The complete `orders-access.integration.test.ts` and
`orders.integration.test.ts` suites passed all 100 tests, including the three
Red cases. The order service, OpenAPI and router unit suites passed all 155
tests. Typecheck, targeted lint, generated OpenAPI check and
`git diff --check` exited 0.

```sh
node --import tsx scripts/check-openapi.ts
node node_modules/vitest/vitest.mjs run src/modules/orders/orders.openapi.test.ts src/shared/http/problem.test.ts
```

```text
 Test Files  2 passed (2)
      Tests  24 passed (24)
```

## Review corrections (Antonio's session, 03/12)

Base: `59ada14` with `develop` `7e14015` merged in `dddb7da`. Each item had
its failing test committed before the change. Narrow commands:
`pnpm exec vitest run <file>` for unit tests and
`pnpm exec vitest run --config vitest.integration.config.ts <file>` for
PostgreSQL tests.

| Item                                               | Red commit | Failing before the change                                                                                           | Green commit |
| -------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------- | ------------ |
| 27.2 limit alone becomes CREDIT_BLOCKED (D30)      | `7b04544`  | service 3 of 89; integration 5 of 83 (`-t submit`)                                                                  | `bb18921`    |
| 27.3 block that records nothing before the preview | `2db00d0`  | service 1 of 90; integration 1 (`-t 27.3`)                                                                          | `5542723`    |
| 27.4 up to 3 pages of 50 titles (D28)              | `f17c40b`  | ERP client 14 of 108                                                                                                | `e53a267`    |
| 27.5 15-second deadline (D34)                      | `0619c39`  | service 1 of 90; composition 1 (timed out after 5 s waiting for a 120 s `Retry-After`)                              | `02958d4`    |
| 27.6 orders in transit and customer lock (D29)     | `b250b7c`  | service 18 of 94 (new commit shape); integration 7 of 12 (`-t 27.6`), including both concurrent submissions passing | `160e30d`    |
| 27.7 SEND_ERROR and 503 (D31)                      | `1a2741d`  | service 2 of 95; integration 3                                                                                      | `a2826e9`    |
| 27.8 logs and CUSTOMER_NOT_FOUND (D48)             | `d4f1b02`  | unit 8 of 308; composition 10 of 34                                                                                 | `5be43ae`    |
| 27.9 10 submissions per minute (D34)               | `08e202d`  | unit 2 of 309; composition 1                                                                                        | `22ae7a5`    |
| 27.13 no note on system transitions (D47)          | `598aa37`  | integration 4 of 135                                                                                                | `97f68e1`    |

`f0b20b6` typed a test of 27.4 that the typecheck refused. 27.10
(`8e1eb74`, example environment) and 27.11 (`dfa4b13`, required port) change
no behavior. The blank seller code case of 27.15 was already green from
`develop`.
