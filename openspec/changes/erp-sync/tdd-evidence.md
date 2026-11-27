# S1-05 TDD evidence

## Customer listing: first incremental page request

The test uses an injected HTTP transport to capture the request for page 2 of updated customers and return a synthetic ERP page.

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "reads an incremental customer page"`

1. The initial run stopped during collection: `Cannot find module './erp-client.js'` and `Tests  no tests`. No assertion ran.
2. The task owner explicitly approved a temporary exception to the Red-phase rule. We added the factory and method signatures to the new ERP module so Vitest could call it. The placeholder resolves to `undefined` and performs no I/O.
3. With the same test and command, Vitest reported `Tests  1 failed (1)` at `expect(requests).toHaveLength(1)`: `expected [] to have a length of 1 but got +0`. This is the Red evidence. The later assertions about request contents and response data still await Green.
4. After implementing the customer listing, the same command and unchanged test reported `Tests  1 passed (1)`. The injected transport saw one GET to the configured origin, the expected query parameters and the team key header. The decoded page preserved the customer and its credit limit in integer cents. The Zod schema follows the required properties and types of Cliente in the ERP Swagger. This scenario covers a successful response.
5. Refactor review at `a918e83`: the customer listing is currently the only operation. Keeping request construction and response validation together makes the complete exchange readable in one place. The same command reported `Tests  1 passed (1)` after review.

## Customer listing: recovery after HTTP 503

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "retries the same customer page"`

Red: the simulated ERP replies with 503 and `Retry-After: 2` on the first call and has a valid page ready for the second. At 1,999 ms the fake transport had received one request. At 2,000 ms the assertion failed: `expected [ …(1) ] to have a length of 2 but got 1`. Vitest reported `1 failed | 1 skipped (2)`. The filter excluded the existing success scenario. The retry request and recovered response assertions follow this failure.

Green: the same command reported `1 passed | 1 skipped (2)`. With the fake clock at 2,000 ms, the transport received a second GET with the original URL and team key, and the caller received the validated page. A successful first response still required only one call (`pnpm test src/shared/erp/erp-client.test.ts`: `2 passed (2)`). TypeScript and the scoped ESLint check passed. This slice handles one retry for a 503 with a delay in whole seconds below five minutes. The remaining round budget and quota cooldown are tracked in the recovery slice.

Refactor: extracted the status and Retry-After checks into a private function returning a delay in milliseconds. At commit `68ecd43` and again after the extraction, `pnpm test src/shared/erp/erp-client.test.ts` reported `2 passed (2)` using the same tests. The listing method now handles waiting and repeating the request in one conditional block.

## Customer listing: short quota wait after HTTP 429

Red: parameterized the recovery test to run the same two-second delay for 503 and 429. With `pnpm test src/shared/erp/erp-client.test.ts -t "429 Retry-After"`, the 1,999 ms check passed. At 2,000 ms Vitest reported `expected [ …(1) ] to have a length of 2 but got 1` (`1 failed | 2 skipped (3)`). The control run, `pnpm test src/shared/erp/erp-client.test.ts -t "503 Retry-After"`, reported `1 passed | 2 skipped (3)`.

Green: added 429 to the status check for the existing single retry. The same focused command reported `1 passed | 2 skipped (3)`. The fake transport received the second request at 2,000 ms with the original URL and team key, and the caller received the recovered page. The full client test file (`pnpm test src/shared/erp/erp-client.test.ts`) reported `3 passed (3)`.

Refactor review at `fa17a52`: both statuses use the same delay function and parameterized test. The review retained that structure. Rerunning `pnpm test src/shared/erp/erp-client.test.ts` reported `3 passed (3)`.

## Customer listing: backoff after HTTP 503 without Retry-After

Scenario: "Temporary outage clears". The test injects a `wait` function into the client and records the order of transport calls and waits. The simulated ERP replies with 503 and no `Retry-After` header, then returns a valid empty page.

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "no Retry-After"`

Red: Vitest reported `expected [ 'request' ] to deeply equal [ 'request', 'wait', 'request' ]` (`1 failed | 3 skipped (4)`). The client made a single request, did not wait and propagated the 503 error. The full file reported `1 failed | 3 passed (4)`, so the earlier scenarios were unaffected. The run used Node v24.21.0 locally; CI uses Node 22.

Green: the client accepts an optional `wait` function and defaults to a timer. A 503 without `Retry-After` now waits a fixed internal delay of 1,000 ms and retries once. This is a provisional technical choice, not a business requirement, and the round deadline still has to bound it. The same focused command reported `1 passed | 3 skipped (4)`. The test checks the order request, wait, request; one positive finite delay; the same URL, method and team key on the retry; and the recovered page for the caller. `pnpm test src/shared/erp/erp-client.test.ts` reported `4 passed (4)`. `pnpm typecheck` and the scoped ESLint and Prettier checks passed.

Refactor after `80ff9bc` (tests only): extracted a shared `emptyPage` fixture and a `createTestClient(transport, wait?)` helper. The helper omits `wait` when it is not supplied because `exactOptionalPropertyTypes` is enabled. Every assertion is unchanged. The fake-timer tests still call the client without `wait`, so they continue to cover the default timer. Production code was left as is because `retryDelayMs` remains short and readable. `pnpm test src/shared/erp/erp-client.test.ts` reported `4 passed (4)`. `pnpm typecheck` and the scoped ESLint and Prettier checks passed.

## Customer listing: bounded retry while the ERP stays unavailable

Scenario: the ERP keeps answering 503 without `Retry-After`. The test records requests and injected waits and expects the call to reject with the HTTP status after `request, wait, request`.

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "stays unavailable"`

Not a Red: the first run reported `1 passed | 4 skipped (5)`. The single retry added in `80ff9bc` already enforces this bound, so the test characterizes existing behavior instead of driving new code.

Mutation check: the retry block in `src/shared/erp/erp-client.ts` was temporarily changed to allow two retries. The full file then reported `1 failed | 4 passed (5)` with `expected [ 'request', 'wait', 'request', …(2) ] to deeply equal [ 'request', 'wait', 'request' ]`. No other test detected the change. After `git checkout -- src/shared/erp/erp-client.ts` restored the committed file, `pnpm test src/shared/erp/erp-client.test.ts` reported `5 passed (5)`. `pnpm typecheck` and the scoped ESLint check passed.

## Customer listing: typed error for a quota delay beyond the round

Scenario: "Quota wait exceeds remaining time", at the client boundary. The ERP replies 429 with `Retry-After: 600`. The client must not wait. It must hand the advertised delay to the service.

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "quota delay longer"`

Red: the event assertion passed, with one request and no wait. Vitest then reported `expected Error: ERP customer listing failed with H… to match object { name: 'ErpRequestError', …(3) }` (`1 failed | 5 skipped (6)`). The rejection was a plain `Error` with only a message. The test checks the fields on the rejection without importing a class that did not yet exist, so the failure was behavioral. The full file reported `1 failed | 5 passed (6)`. ESLint flagged an unnecessary `String()` in the new test, which was removed before Green.

Green: `src/shared/erp/erp-client.ts` exports `ErpRequestError` with `kind`, `status` and `retryAfterMs`. `advertisedDelayMs` reads `Retry-After` in whole seconds without the five-minute cap. `retryDelayMs` still retries only below five minutes. A 429 that is not retried raises `ErpRequestError` with kind `rate_limited`, and the message is unchanged and contains no key. Other statuses still raise a plain `Error` until their own scenarios. The focused command reported `1 passed | 5 skipped (6)`. `pnpm test src/shared/erp/erp-client.test.ts` reported `6 passed (6)`. `pnpm typecheck`, the scoped ESLint check and Prettier passed.

Refactor review: skipped by agreement. `ErpRequestError` has a single caller and one kind. The scenarios for `unavailable`, `rejected_credentials`, `invalid_request` and `invalid_payload` will show whether it should move to its own module for reuse by orders. No code changed after Green.

## Customer listing: five-minute retry boundary

Scenarios: a 429 with `Retry-After: 299` waits 299,000 ms, retries once and returns the page. A 429 with `Retry-After: 300` performs one request, does not wait and rejects with `ErpRequestError` (`rate_limited`, status 429, `retryAfterMs` 300,000).

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "five minutes"`

Not a Red: the first run reported `2 passed | 6 skipped (8)`. The boundary already existed in `451427a`, so these tests characterize it.

Mutation checks were run on `src/shared/erp/erp-client.ts`, and the committed file was restored with `git checkout` after each one:

- Changing `delayMs < maxClientRetryDelayMs` to `<=` made only the 300-second test fail. The result was `1 failed | 7 passed (8)`, with `expected [ 'request', 'wait', 'request' ] to deeply equal [ 'request' ]`.
- Lowering `maxClientRetryDelayMs` to 299 seconds made only the 299-second test fail. The result was `1 failed | 7 passed (8)`, rejecting with `ERP customer listing failed with HTTP 429.`

After restoration, `pnpm test src/shared/erp/erp-client.test.ts` reported `8 passed (8)`. `pnpm typecheck`, the scoped ESLint check and Prettier passed.

## Customer listing: typed error for an unavailable ERP

Scenarios: the ERP keeps answering 503 without `Retry-After` (expected events: request, wait, request), or answers 503 with `Retry-After: 600` (expected event: request). Both must reject with `ErpRequestError` of kind `unavailable`, status 503 and the advertised delay, which is undefined in the first case and 600,000 ms in the second. The message must not contain the team key.

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "unavailable ERP"`

Red: in both cases the event assertion passed. Vitest then reported `expected Error: ERP customer listing failed with H… to match object { name: 'ErpRequestError', …(3) }` (`2 failed | 8 skipped (10)`). The full file reported `2 failed | 8 passed (10)`.

Green: `ErpFailureKind` now accepts `rate_limited` and `unavailable`. A status-to-kind map raises `ErpRequestError` for both 429 and 503. Other statuses still raise a plain `Error` until their own scenarios. The focused command reported `2 passed | 8 skipped (10)`. `pnpm test src/shared/erp/erp-client.test.ts` reported `10 passed (10)`, including the earlier persistent-503 test that checks the message. `pnpm typecheck`, the scoped ESLint check and Prettier passed.

Refactor review: skipped by agreement. The status-to-kind map and `retryDelayMs` both name 429 and 503, but they answer different questions. 401 and 422 will gain a kind without being retryable, so merging them would be wrong. Moving the error type to its own module will be reassessed once all four kinds exist. No code changed after Green.

## Customer listing: typed errors for rejected credentials and invalid requests

Scenarios: the ERP answers 401 or 422 with a synthetic `application/problem+json` body whose `detail` echoes the team key. The client must not wait or retry. It must reject with `ErpRequestError` of kind `rejected_credentials` (401) or `invalid_request` (422), with the status and no advertised delay. The message must contain neither the key nor the ERP detail.

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "without retrying"`

Red: in both cases the event assertion passed with one request. Vitest then reported `expected Error: ERP customer listing failed with H… to match object { name: 'ErpRequestError', …(3) }` (`2 failed | 10 skipped (12)`). The full file reported `2 failed | 10 passed (12)`.

Green: `ErpFailureKind` gained `rejected_credentials` and `invalid_request`, and the status-to-kind map gained 401 and 422. `retryDelayMs` is unchanged, so neither status is retried. The focused command reported `2 passed | 10 skipped (12)`. The full file reported `12 passed (12)`. `pnpm typecheck`, the scoped ESLint check and Prettier passed.

Mutation check: the uncommitted Green file was first copied to a scratch backup. The error message was then temporarily changed to append `await response.text()`. Both scenarios failed with `expected 'ERP customer listing failed with HTTP…' not to contain 'test-team-key'` (`2 failed | 10 passed (12)`). The file was restored from the backup and confirmed identical with `cmp`, and the full file again reported `12 passed (12)`.

Refactor review: skipped by agreement. `invalid_payload` is the last kind listed in the design, and it comes from response validation rather than the HTTP status. The placement of `ErpRequestError` and the status-to-kind map will be reassessed after that scenario. No code changed after Green.

## Customer listing: typed error for an invalid payload

Scenarios: the ERP answers 200 with a page outside the contract, where a synthetic customer has `limiteCreditoCentavos` as a string, or with a body that is not JSON (`<html>gateway page</html>`). The client must not retry. It must reject with `ErpRequestError` of kind `invalid_payload`, status 200 and no advertised delay. The message must not contain the team key, the synthetic company name, the synthetic CNPJ or any fragment of the body.

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "invalid payload"`

Red: the event assertion passed with one request. Vitest reported `expected ZodError: [ { "expected": "number", … } ] to match object { name: 'ErpRequestError', …(3) }` and `expected SyntaxError: Unexpected token '<', "<html… to match object { name: 'ErpRequestError', …(3) }` (`2 failed | 12 skipped (14)`). The native JSON error copies the start of the body into its message (`Unexpected token '<', "<html>gate"... is not valid JSON`). An assertion that the message does not contain `<html` was therefore added before Green. A first draft checked for `gateway page`, which the truncated native message never contains, so it was replaced. The run still reported `2 failed | 12 skipped (14)`.

Green: `ErpFailureKind` gained `invalid_payload`. The client reads the body as `unknown` and validates it with `safeParse`. A JSON read failure or a schema failure raises `ErpRequestError` with the fixed message `ERP customer listing returned an invalid payload.`. The original `ZodError` or `SyntaxError` is not attached, because it may carry body fragments. The focused command reported `2 passed | 12 skipped (14)`. The full file reported `14 passed (14)`. `pnpm typecheck`, the scoped ESLint check and Prettier passed.

Mutation checks: the uncommitted Green file was copied to a scratch backup and restored after each mutation. Both restorations were confirmed identical with `cmp`.

- Appending `JSON.stringify(body)` to the message made the contract scenario fail with `not to contain 'Synthetic Private Customer'` (`1 failed | 13 passed (14)`).
- Forwarding the native JSON error as the message made the non-JSON scenario fail with `not to contain '<html'` (`1 failed | 13 passed (14)`).

After restoration, the full file reported `14 passed (14)`.

Refactor after `9cd8ed8` (all five failure kinds present):

- **Production.** `ErpFailureKind`, `ErpRequestError` and the status-to-kind map moved to `src/shared/erp/erp-request-error.ts`. The error is now the contract that the sync service and, later, the orders module consume, separate from the transport. The client reads the map through `failureKindForStatus` and imports the module directly, without a barrel. The generic page request was not extracted, because products and receivables will show its shape.
- **Tests.** The repeated recording wait (8 copies) became `recordingWait(events, waits?)`. The repeated rejection capture (4 copies) became `captureRejection(promise)`. `git diff` showed no changed `expect` line.

`pnpm test src/shared/erp/erp-client.test.ts` reported `14 passed (14)`. `pnpm typecheck`, the scoped ESLint check, Prettier and `pnpm test:architecture` (`3 passed (3)`) passed.

## Product listing: first incremental page request

Contract: the public `openapi.json` (ERP API 3.3.0) was inspected on 2026-11-25 without calling data endpoints. `Produto` requires `codigo`, `descricao`, `categoria`, `unidade`, `precoTabelaCentavos` (integer), `ativo` (boolean) and `atualizadoEm`. The page envelope matches the customer listing. The same specification types the receivable `numero` as an integer.

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "product page"`

Red: `TypeError: client.listProducts is not a function` (`1 failed | 14 skipped (15)`). The test file was collected and the other scenarios ran (`1 failed | 14 passed (15)`), so no placeholder was needed. `pnpm typecheck` reported TS2339 for the missing operation, as expected before Green.

Green: added `productSchema`, `productPageSchema` and `listProducts`. The method deliberately duplicates the customer flow with the `/v1/produtos` path, the product schema and "ERP product listing" messages. This duplication is the minimal step and is reserved for the next Refactor. The test checks one GET to `/v1/produtos` with `pagina`, `tamanho` and `atualizadoDesde`, the team key, and a validated page holding an inactive synthetic product priced in integer cents. The focused command reported `1 passed | 14 skipped (15)`. The full file reported `15 passed (15)`. `pnpm typecheck`, the scoped ESLint check and Prettier passed.

Refactor after `59c5442`: extracted a private generic `listPage(path, resourceLabel, pageSchema, query)` inside `createErpClient`. It builds the URL, performs the single retry, maps failures to `ErpRequestError`, reads the body and validates it. It returns `z.output` of the given page schema, so each operation keeps its inferred type. `listCustomers` and `listProducts` are now one-line calls with their path, label and schema, and the messages still name the resource. The query shape became a `ListQuery` interface after ESLint flagged the first draft written as a `type` (`consistent-type-definitions`). `src/shared/erp/erp-client.ts` changed by +65/−109 lines, and the tests were untouched. `pnpm test src/shared/erp/erp-client.test.ts` reported `15 passed (15)`. `pnpm typecheck`, the scoped ESLint check, Prettier and `pnpm test:architecture` (`3 passed (3)`) passed.

## Shared listing behavior: characterization per resource

Two existing tests became parameterized by resource through a `listingResources` table (customer, `/v1/clientes`; product, `/v1/produtos`):

- The 503 retry without `Retry-After` now also asserts the requested path.
- The invalid-payload test runs for both resources. Each case lists the body fragments that must stay out of the message. The product case uses a synthetic product whose `ativo` is `"sim"` instead of a boolean.

Command: `pnpm test src/shared/erp/erp-client.test.ts`

Not a Red: the first run reported `18 passed (18)`. The shared `listPage` from `d9c6f9d` already gives products this behavior, so the tests characterize it.

Mutation check: `listProducts` was temporarily rewritten to call the ERP directly, without `listPage`, its retry or its typed errors. Three product cases failed (`3 failed | 15 passed (18)`):

- the retry case, with `expected [ 'request' ] to deeply equal [ 'request', 'wait', 'request' ]`;
- the contract case, which raised a raw `ZodError`;
- the non-JSON case, which raised a raw `SyntaxError`.

The successful product page test still passed, which shows it alone could not detect the bypass. `git checkout -- src/shared/erp/erp-client.ts` restored the committed file, after which the full file reported `18 passed (18)`. `pnpm typecheck`, the scoped ESLint check and Prettier passed.

## Receivable listing: first incremental page request

Contract: `Titulo` in the public `openapi.json` 3.3.0 requires the following fields:

- `numero`, `pedidoErp` and `valorCentavos` as integers;
- `cliente`, `parcela`, `emissao`, `vencimento` and `atualizadoEm` as strings;
- `pagamento` as a string or `null`;
- `status` as one of `PAGO`, `EM_ABERTO` or `VENCIDO`.

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "receivable page"`

Red: `TypeError: client.listReceivables is not a function` (`1 failed | 18 skipped (19)`). The full file reported `1 failed | 18 passed (19)`, and `pnpm typecheck` reported TS2339 for the missing operation.

Green: added `receivableSchema`, `receivablePageSchema` and `listReceivables` as a single call to the shared `listPage` with `/v1/titulos`. The test checks one GET to `/v1/titulos` with `pagina`, `tamanho` and `atualizadoDesde`, and the team key. It also checks the validated page, which holds an open synthetic installment with `pagamento: null` and integer identifiers and cents. The focused command reported `1 passed | 18 skipped (19)`, and the full file reported `19 passed (19)`. `pnpm typecheck`, the scoped ESLint check and Prettier passed.

The listing copies what the ERP publishes (titles issued since 2026-10-01). Whether earlier unpaid installments count toward credit remains Sérgio's open decision.

Refactor after `553e487`: the page envelope repeated by the three resources (`dados`, `pagina`, `tamanho`, `total`, `totalPaginas`) became `pageOf(itemSchema)`. The three page schemas now call it. `src/shared/erp/erp-client.ts` changed by +13/−21 lines, and the tests were untouched.

`pnpm test src/shared/erp/erp-client.test.ts` reported `19 passed (19)`. `pnpm typecheck`, the scoped ESLint check, Prettier and `pnpm test:architecture` (`3 passed (3)`) passed.

The runtime tests cannot see static types. A temporary probe file therefore assigned results of all three listings to their expected types: credit cents as a number, receivable status as the enum, `pagamento` as a string or null, and product `ativo` as a boolean. It also included a `@ts-expect-error` assigning cents to a string. `tsc --noEmit` exited 0, so the inferred types were preserved and the wrong assignment was still rejected. The probe was deleted afterwards.

## Receivable listing: characterization of shared behavior and paid titles

Changes to the tests:

- Receivables (`/v1/titulos`) joined `listingResources`, so the 503 retry and invalid-payload scenarios now also run for them.
- The invalid receivable case is a synthetic title with `status: "QUITADO"`, outside the enum. The message must not contain the status, the amount or the customer code.
- A new valid case reads a paid title with `pagamento: "2026-11-03"` and `status: "PAGO"`.

Command: `pnpm test src/shared/erp/erp-client.test.ts`

Not a Red: the first run reported `23 passed (23)`, because `listReceivables` already uses `listPage` and a nullable `pagamento`. `pnpm typecheck`, the scoped ESLint check and Prettier passed.

Mutation checks were run on the file committed at `208efd1`, which `git checkout` restored after each one:

- Rewriting `listReceivables` to call the ERP directly, without `listPage`, made the three receivable cases fail (`3 failed | 20 passed (23)`). The retry case reported `expected [ 'request' ] to deeply equal [ 'request', 'wait', 'request' ]`. The contract case raised a raw `ZodError`, and the non-JSON case raised a raw `SyntaxError`.
- Narrowing `pagamento` to `z.null()` made only the paid-title test fail (`1 failed | 22 passed (23)`), with `promise rejected "ErpRequestError: ERP receivable listing r…" instead of resolving`.

After restoration, the full file reported `23 passed (23)`.

## Persistence: idempotent customer upsert in PostgreSQL

Before the code, the data model, the Testcontainers strategy and the risks were added to `design.md`. The risks cover migration order relative to S1-01 and the committed generated client. `openspec validate erp-sync --strict` reported `Change 'erp-sync' is valid`.

Scenario: "Later round receives an update twice". Saving the same customer twice, then saving an updated credit limit twice, leaves one row for the ERP code. That row holds the new limit as integer cents.

Command: `pnpm test:integration`. `tests/integration/start-postgres.ts` starts `postgres:17-alpine` with Testcontainers and runs `prisma migrate deploy` against it.

Red: the task owner explicitly authorized a one-time placeholder so the first persistence test fails on behavior instead of a missing module. `createErpSyncRepository` had a `saveCustomers` that did nothing and a `findCustomers` that returned `[]`, with no table and no database access. The container started and `migrate deploy` ran (no migrations yet). Vitest then reported `expected [] to have a length of 1 but got +0` (`1 failed (1)`). `pnpm typecheck`, ESLint, `pnpm test` (`63 passed (63)`) and `pnpm test:architecture` passed.

Green:

- `prisma/schema.prisma` gained the `CustomerStatus` enum and a `Customer` model mapped to `customers`, with `erp_code` as the primary key.
- The additive migration `20261125000000_add_erp_customers` was generated with `prisma migrate diff --from-empty --to-schema` and reviewed. It sorts after S1-01's `20261124000000` migration. The `CREATE SCHEMA IF NOT EXISTS "public"` line that `--from-empty` emits was removed before the migration was applied anywhere, to match the existing migration style.
- `pnpm db:generate` regenerated the committed client. This removed the stale `ExampleItem` model and added `Customer`.
- `ErpCustomer` is exported from the client.
- `saveCustomers` upserts every customer by `erp_code` in one transaction. `findCustomers` returns the ERP code and credit limit ordered by code.

`pnpm test:integration` reported `1 passed (1)`. `pnpm typecheck`, `pnpm lint`, Prettier, `pnpm test` (`63 passed (63)`) and `pnpm test:architecture` (`3 passed (3)`) passed. `pnpm test:container` is deferred to the closing gates.

Commit `0f0e8d4` was made by the task owner with `--no-verify`. The pre-commit hook runs `lint-staged`, which stalled on Windows at `prettier --write` for the 15 staged files. With `--concurrent false` it also stalled before ESLint started, while `prettier --check` on each file finished in under a second. The cause is still under investigation and should become a separate tooling task. Before the commit, the staged content was backed up and later compared byte for byte with the commit diff. On the commit, the following passed:

- the hook-equivalent `prettier --check` and `eslint` on the committed files;
- `pnpm format:check`, `pnpm lint` and `pnpm typecheck`;
- `pnpm test` (`63 passed (63)`) and `pnpm test:architecture` (`3 passed (3)`);
- `pnpm spec:validate` (`2 passed, 0 failed`), `pnpm openapi:check` and `pnpm skills:check`;
- `pnpm test:integration` (`1 passed (1)`).

## Persistence: characterization of every customer field

Scenario: one page with two synthetic customers is saved, one `BLOQUEADO` and one `INATIVO`, given in reverse code order. The test reads the persisted rows directly through Prisma and expects:

- every column to match the ERP field it comes from;
- `registered_on` to be the same calendar date at UTC midnight;
- `erp_updated_at` to be the same instant, including `23:30-03:00` → `02:30Z` on the next day;
- cents to be preserved up to 60,000,000;
- `findCustomers` to return codes in ascending order.

The expected values are absolute instants. This matters because the development machine runs in `America/Fortaleza` (−03:00), the same offset as the ERP, so a mapping that dropped the offset would pass locally and fail in UTC CI.

Command: `pnpm test:integration`

Not a Red: the first run reported `2 passed (2)`, because `0f0e8d4` already maps every field. `pnpm typecheck`, ESLint and Prettier passed.

Mutation checks were run on `src/modules/erp-sync/erp-sync.repository.ts`, which `git checkout` restored after each one. Each mutation made only the new test fail (`1 failed | 1 passed (2)`):

- Swapping `city` and `state` made the deep row comparison fail.
- Reading `atualizadoEm` as UTC (offset dropped, `Z` appended) made the deep row comparison fail.
- Reversing the read order produced `expected [ 'C0010', 'C0003' ] to deeply equal [ 'C0003', 'C0010' ]`.

After restoration, `pnpm test:integration` reported `2 passed (2)`.

## Persistence: idempotent product upsert in PostgreSQL

Scenario: a page with an active and an inactive synthetic product is saved twice, then a repriced version of the active product is saved twice. `findProducts` must return one row per ERP code, ordered by code, with the new price in integer cents and the inactive product kept.

Command: `pnpm test:integration`

Red: `TypeError: repository.saveProducts is not a function` (`1 failed | 2 passed (3)`). The file was collected, PostgreSQL started and the customer tests ran, so no placeholder was needed. `pnpm typecheck` reported TS2339 for `saveProducts` and `findProducts`.

Green:

- `prisma/schema.prisma` gained a `Product` model mapped to `products`, with `erp_code` as the primary key.
- The additive migration `20261125000100_add_erp_products` contains only `CREATE TABLE "products"`. `prisma migrate diff --from-migrations` requires a shadow database URL in `prisma.config.ts`, which was left unchanged. The SQL was therefore generated with `prisma migrate diff --from-schema <schema at HEAD> --to-schema prisma/schema.prisma --script`. The customer migration was not touched.
- `pnpm db:generate` added `Product` to the committed client.
- `ErpProduct` is exported from the client.
- `saveProducts` upserts by `erp_code` in one transaction, and `findProducts` returns code, price and active flag ordered by code.

`pnpm test:integration` reported `3 passed (3)`. `pnpm typecheck`, `pnpm lint`, Prettier, `pnpm test` (`63 passed (63)`) and `pnpm test:architecture` (`3 passed (3)`) passed.

## Persistence: characterization of every product field

Scenario: a synthetic product updated at `23:45-03:00` is saved. Read directly through Prisma, it must keep description, category, unit, price in integer cents and the active flag. `erp_updated_at` must be the same instant, `02:45Z` on the next day.

Command: `pnpm test:integration`

Not a Red: the first run reported `4 passed (4)`, because `75f4fb2` already maps every product field. `pnpm typecheck` and ESLint passed.

Mutation checks were run on `src/modules/erp-sync/erp-sync.repository.ts`, which `git checkout` restored after each one:

- Swapping description and category failed only the new test (`1 failed | 3 passed (4)`).
- Reading the product time as UTC failed only the new test (`1 failed | 3 passed (4)`).

After restoration, the suite reported `4 passed (4)`.

## Persistence: idempotent receivable upsert in PostgreSQL

Scenario: a page with an open title (`pagamento: null`) and a paid title is saved twice. The open title then arrives paid and is saved twice. `findReceivables` must return one row per ERP number, ordered by number, both with status `PAGO`, the amount in integer cents and the right payment date.

Command: `pnpm test:integration`

Red: `TypeError: repository.saveReceivables is not a function` (`1 failed | 4 passed (5)`). `pnpm typecheck` reported TS2339 for `saveReceivables` and `findReceivables`.

Green:

- `prisma/schema.prisma` gained the `ReceivableStatus` enum and a `Receivable` model mapped to `receivables`, with `erp_number` as the integer primary key and a nullable `paid_on` date. Following the design, there is no foreign key to customers.
- The additive migration `20261125000200_add_erp_receivables` contains only the enum and table. It was generated by diffing the schema at HEAD against the new schema, and reviewed.
- `pnpm db:generate` added `Receivable` to the committed client.
- `ErpReceivable` is exported from the client.
- `saveReceivables` upserts by `erp_number` in one transaction and keeps a `null` payment as `null`. `findReceivables` returns number, amount, payment date and status ordered by number.

`pnpm test:integration` reported `5 passed (5)`. `pnpm typecheck`, `pnpm lint`, Prettier, `pnpm test` (`63 passed (63)`) and `pnpm test:architecture` (`3 passed (3)`) passed.

## Persistence: characterization of every receivable field

Scenario: an overdue synthetic title (`VENCIDO`, `pagamento: null`) belongs to customer `C9999`, which is not in the database. Read directly through Prisma, it must keep:

- customer code, ERP order number and installment;
- the amount in integer cents;
- the issue and due dates;
- a `null` payment date and the status;
- `erp_updated_at` as the same instant, `23:59-03:00` → `02:59Z` on the next day.

The test also confirms that customer `C9999` is still absent, which shows that the title was stored without a foreign key, as the design decided.

Command: `pnpm test:integration`

Not a Red: the first run reported `6 passed (6)`, because `0d94389` already maps every receivable field. `pnpm typecheck` and ESLint passed.

Mutation checks were run on `src/modules/erp-sync/erp-sync.repository.ts`, which `git checkout` restored after each one. Each mutation failed only the new test (`1 failed | 5 passed (6)`):

- swapping the issue and due dates;
- storing a `null` payment as the due date;
- reading the title time as UTC.

After restoration, the suite reported `6 passed (6)`.

## Persistence: resume a customer page across database connections

Command: `pnpm test:integration src/modules/erp-sync/erp-sync.repository.integration.test.ts -t "resumes the next customer page"`

Red: a fresh connection read the synthetic customer saved by the writer. The migrated PostgreSQL database then reported that `public.sync_state` was absent: `expected [ { present: false } ] to deeply equal [ { present: true } ]` (`1 failed | 6 skipped (7)`). The subsequent assertions require the customer checkpoint to preserve the incremental filter and next page, and the product checkpoint to be absent. Page rollback, round deadlines (including stalled network I/O and retry waits), persisted cooldowns, and protected operational entry points remain separate scenarios.

Green: the same command reported `1 passed | 6 skipped (7)` after the additive migration and the transactional checkpoint write. The second connection read the saved customer, the original incremental filter and next page 2. The product checkpoint was absent. The full `pnpm test:integration` run reported `7 passed (7)`, and `pnpm typecheck` exited with code 0.

Refactor: the test now removes the synthetic customer and its checkpoint in one cleanup transaction and disconnects the reader even if cleanup fails. The same filtered command reported `1 passed | 6 skipped (7)`. The full `pnpm test:integration` run reported `7 passed (7)`.

## Persistence: rollback when a customer checkpoint write fails

`pnpm test:integration src/modules/erp-sync/erp-sync.repository.integration.test.ts -t "rolls back the customer page"` reported `1 passed | 7 skipped (8)` against the existing transaction. A test-only PostgreSQL constraint rejects checkpoint page 3 after the customer writes. An independent connection confirms page 2, the original credit limit and the absence of the new customer.

Mutation check: executing the writes individually yielded `1 failed | 7 skipped (8)`. The reader saw a credit limit of 100 instead of 5,000,000 cents and the extra customer. After restoring the transaction, `pnpm test:integration` reported `8 passed (8)`.

## Persistence: resume products independently of customers

Red: `pnpm test:integration src/modules/erp-sync/erp-sync.repository.integration.test.ts -t "resumes the next product page"` reported `1 failed | 8 skipped (9)`. A second connection read the saved product and the original customer checkpoint at page 5. The product checkpoint returned `null` instead of page 2 with the incremental filter `2026-11-24T12:00:00.000Z`.

Green: the same filtered command reported `1 passed | 8 skipped (9)`. The product upserts and optional product checkpoint now share a transaction. The second connection read page 2 with the original filter for products and page 5 for customers. The full `pnpm test:integration` run reported `9 passed (9)`, and `pnpm typecheck` exited with code 0.

Refactor: customer and product writes share a private page transaction that appends the optional checkpoint for the specified resource. The first filtered run stopped during Prisma migration setup before any test executed. Retrying `pnpm test:integration src/modules/erp-sync/erp-sync.repository.integration.test.ts -t "resumes the next|rolls back the customer page"` reported `3 passed | 6 skipped (9)`. The full `pnpm test:integration` run reported `9 passed (9)`.

## Persistence: resume receivables independently of customers and products

Red: `pnpm test:integration src/modules/erp-sync/erp-sync.repository.integration.test.ts -t "resumes the next receivable page"` reported `1 failed | 9 skipped (10)`. A second connection read the saved receivable and the original customer and product checkpoints (pages 5 and 3). The receivable checkpoint returned `null` instead of page 2 with the incremental filter `2026-11-23T12:00:00.000Z`.

Green: the same command reported `1 passed | 9 skipped (10)`. The second connection read the receivable checkpoint at page 2 with the original filter, and the customer and product checkpoints at pages 5 and 3. All three resources now use the same page transaction. The full `pnpm test:integration` run reported `10 passed (10)`, and `pnpm typecheck` exited with code 0.

Refactor review: each resource maps its own ERP records and passes the writes and optional checkpoint to the existing `savePage` transaction. This already covers receivables without another structural change. Running `pnpm test:integration src/modules/erp-sync/erp-sync.repository.integration.test.ts -t "resumes the next|rolls back the customer page"` reported `4 passed | 6 skipped (10)`. The full integration suite reported `10 passed (10)`. Verification, coverage and build passed.

## Recovery: a quota delay exceeds the remaining round time

Red: `pnpm test src/shared/erp/erp-client.test.ts -t "beyond the remaining round time"` reported `1 failed | 23 skipped (24)`. With 10 seconds remaining when the ERP advertises a 30-second delay, the client recorded `["request", "wait", "request"]` instead of `["request"]`. The test uses a controlled clock and a simulated transport and wait.

Green: the same command reported `1 passed | 23 skipped (24)`. The client made one request, skipped the wait and returned the rate-limit error with the advertised 30,000 ms delay. The complete ERP client test file reported `24 passed (24)`, and `pnpm typecheck` exited with code 0.

Refactor review: retained the response-based retry policy in `retryDelayMs` and the remaining-time check immediately before scheduling a wait. The caller's deadline is local to the round. It never enters the ERP request URL. `pnpm test src/shared/erp/erp-client.test.ts` reported `24 passed (24)`. Verification, coverage and build passed.

## Recovery: cancel a stalled request at the round deadline

Red: `pnpm test src/shared/erp/erp-client.test.ts -t "cancels a stalled request"` reported `1 failed | 24 skipped (25)`. With a controlled clock and a transport waiting for cancellation, the request remained pending just before the deadline. At the deadline its signal was still not aborted (`expected false to be true`). Further assertions require rejection, one request and no remaining timers. The fixture releases its pending response during cleanup.

Green: the same command reported `1 passed | 24 skipped (25)`. At the deadline the transport received cancellation, the call rejected, one request had been issued and no timers remained. A deadline timer controls the fetch signal and is cleared in a finally block after the listing finishes. The complete client suite reported `25 passed (25)`; `pnpm typecheck` exited with code 0.

Refactor: reviewed timer lifetime through response-body consumption and cancellation propagation. Lint identified void arrow callbacks and an untyped rejection reason in the simulated transport; explicit callback blocks and an Error guard corrected them. The final verify run passed 65 tests, 3 architecture tests, typecheck, lint, strict OpenSpec validation, OpenAPI and skills checks. Coverage and build passed before these callback-style corrections. Separate boundary tests for body consumption, expired deadlines and retry timing remain planned in the recovery block.

## Remaining delivery grouping

Following the user's request to group related cycles and commits, plan the remaining work around three functional deliveries: round orchestration with incremental pagination and deadline recovery; durable cooldown and concurrency coordination; and protected HTTP operations with the local command and operator documentation. Group related Red scenarios before their Green phase and propose commits for completed deliveries.

## Grouped recovery block: round orchestration

Prepared integration scenarios for initial multi-page loads across all three resources, incremental replay with a one-second test overlap, resume through a fresh service instance, and an exhausted budget. Tests use the real ERP client and repository with disposable PostgreSQL, a simulated transport and an injected clock. Test settings use a 290-second budget; production defaults remain to be decided.

The first run failed because the service module was absent. A minimal executable service interface was then introduced, returning interrupted without issuing requests. This scaffold is unfinished production code and must be completed before committing the delivery.

Command: `pnpm test:integration src/modules/erp-sync/erp-sync.service.integration.test.ts`

Result after scaffolding: `3 failed | 1 passed (4)`. Initial load returns interrupted instead of completed; incremental calls are absent; resume has zero saved customers instead of one. The exhausted-budget guard passes with the inert scaffold and is not evidence of implemented deadline handling. Additional client characterization covers stalled response-body cancellation and an already expired deadline. Both pass with the existing implementation; the client suite reports 27 passed (27). Further deadline boundaries remain part of the grouped recovery work.

Green for round orchestration: the focused service suite reported 4 passed (4), and the full PostgreSQL suite reported 14 passed (14). The service copies pages for customers, products and receivables, persists active scan starts and completed incremental bounds with page writes, and resumes failed pages. Additive migration 20261125000400 adds nullable fields for existing checkpoints. Legacy active checkpoints conservatively retain their previous filter as a boundary when their original start time is unknown.

The final verify run passed 67 tests and 3 architecture tests, typecheck, lint, strict OpenSpec validation, OpenAPI and skills checks. Initial implementation and lint failures were corrected before this run. The service currently returns interrupted on failures and checks its deadline between operations. Database operation timeouts, diagnostic failure classification, durable cooldowns, concurrency leases and last fully successful round state remain pending. A passing exhausted-budget scenario does not establish a strict bound on in-flight database operations.

## Consolidation of the round orchestration block

`design.md` now records the following, and `openspec validate erp-sync --strict` reported `Change 'erp-sync' is valid`:

- the `sync_state` columns;
- the sequential round, its resume rule and the overlap-based filter, with the alternatives rejected;
- the deadline-bounded client call;
- the known gaps for the next slice: failures reported as `interrupted`, no failure record, no persisted rate-limit delay, `TimeoutError` outside the typed error contract, and two clocks.

`prisma format` aligned the two new `SyncState` columns, and `prisma format --check` now passes. `pnpm db:generate` changed the same four generated files as before.

The hand-written migration `20261125000400_add_erp_incremental_bounds` was compared with `prisma migrate diff --from-schema <schema at HEAD> --to-schema prisma/schema.prisma --script`. Both add the same two nullable `TIMESTAMPTZ(3)` columns; only the column order differs.

`pnpm format:check` and `pnpm verify` passed (`67 passed (67)` unit, `3 passed (3)` architecture, OpenSpec `2 passed, 0 failed`). `pnpm test:integration` reported `14 passed (14)`.

## Round outcome, failure record and rate-limit cooldown

Specification first:

- `spec.md` gained the "Round outcome" requirement with seven scenarios: completed, out of time, rejected key, rate-limit delay beyond the round, trigger during the cooldown, cooldown ended, and stalled request.
- `design.md` records the single-row `erp_sync_status` table, the four round results, `unexpected` for errors outside the contract, the `timeout` kind and the shared injected clock.
- The alternatives rejected are a run-history table (S1-13) and an in-memory cooldown.

`openspec validate erp-sync --strict` reported `Change 'erp-sync' is valid`.

Red:

- **Service.** `pnpm test:integration src/modules/erp-sync/erp-sync.service.integration.test.ts` reported `6 failed | 4 passed (10)`. The completed and out-of-time cases failed with `createErpSyncRepository(...).findStatus is not a function`. The rejected-key, rate-limit, HTTP 500 and transport-failure cases failed with `expected { status: 'interrupted' } to deeply equal { status: 'failed', … }`. A guarded raw-SQL cleanup kept the new table from breaking test setup before it existed.
- **Client.** `pnpm test src/shared/erp/erp-client.test.ts` reported `4 failed | 24 passed (28)`. The three deadline tests received `DOMException … TimeoutError` instead of `ErpRequestError` with `kind: "timeout"`. The new injected-clock test was rejected with that `TimeoutError`, because the client read the wall clock, set one hour ahead.
- `pnpm typecheck` reported TS2339 (`findStatus`) and TS2353 (`now`).

Green:

- **Database.** The additive migration `20261125000500_add_erp_sync_status` adds the `SyncOutcome` enum and the `erp_sync_status` table. Its SQL was generated from the schema at HEAD, plus a `CHECK ("id" = 1)` to keep one row. `pnpm db:generate` followed.
- **Repository.** `findStatus` and `recordOutcome` were added. `last_succeeded_at` changes only on `completed`.
- **Service.** A trigger before `cooldown_until` returns `cooling_down` without an ERP request. `ErpRequestError` becomes `failed` with its kind, and a rate limit stores `now + retryAfterMs`. Any other error becomes `unexpected`. Completed and interrupted rounds are recorded.
- **Client.** `ErpFailureKind` gained `timeout`, and the deadline abort raises `ErpRequestError` with a fixed message and no status. The client reads an optional injected `now` instead of the wall clock.
- **Existing test.** The resume test used HTTP 502 and expected `interrupted`. Under the new specification an undocumented status is a failure, so it now expects `{ status: "failed", kind: "unexpected" }`. The resume behavior it checks is unchanged.

The client suite reported `28 passed (28)`, and `pnpm test:integration` reported `20 passed (20)`.

Refactor:

- The guarded raw-SQL cleanup became `database.erpSyncStatus.deleteMany()`.
- The design risk listing the closed gaps was replaced by the remaining trade-off: a shared-key cooldown blocks every resource, and a skipped round keeps the failure that caused it.
- ESLint flagged two unnecessary `as typeof fetch` casts in the new test, which `eslint --fix` removed.

`pnpm verify` passed (`68 passed (68)` unit, `3 passed (3)` architecture, OpenSpec `2 passed, 0 failed`). `pnpm format:check`, `prisma format --check` and `pnpm build` passed. `pnpm test:integration` reported `20 passed (20)`. `pnpm test:coverage` reported 96.63% lines and 89.65% branches.

## One round at a time: database lease

Specification first:

- `spec.md` gained "One round at a time" with three scenarios: overlapping trigger, abandoned round expires, and round loses its turn.
- `design.md` records a single-row `erp_sync_lease` table taken by a conditional upsert, a lifetime of the round budget plus a margin, and an ownership check that locks the lease row inside every page and outcome transaction.
- The alternatives rejected are a lease column in `erp_sync_status`, because the first round would invent an outcome, and advisory locks, because pooled serverless connections do not follow the round.

`openspec validate erp-sync --strict` reported `Change 'erp-sync' is valid`.

Red: `pnpm test:integration src/modules/erp-sync/erp-sync.service.integration.test.ts` reported `2 failed | 10 passed (12)`.

- In the overlap scenario, a second round started while the first waited on its first request, and it returned `expected { status: 'completed' } to deeply equal { status: 'already_running' }`.
- In the takeover scenario, a round waiting on its customer page was overtaken by a round triggered 400 seconds later. When released, it still saved and returned `completed` instead of `{ status: "failed", kind: "lease_lost" }`.

Green:

- **Database.** The additive migration `20261125000600_add_erp_sync_lease` creates `erp_sync_lease` with `CHECK ("id" = 1)`. It was generated from the schema at HEAD, and `pnpm db:generate` followed.
- **Repository.**
  - `acquireLease` runs `INSERT … ON CONFLICT (id) DO UPDATE … WHERE expires_at <= now RETURNING owner`, and `releaseLease` deletes only the caller's lease.
  - The page writes moved to interactive transactions. When a lease is given, each one first runs `UPDATE erp_sync_lease SET owner = owner WHERE owner = $owner AND expires_at > $now`, which locks the row, and throws `LeaseLostError` on zero rows.
  - `recordOutcome` uses the same check.
- **Service.** Each round uses a random owner and a lease lifetime that defaults to the budget plus 30 seconds. A live lease returns `already_running` before any ERP request. A lost lease returns `lease_lost` without writing the status. The lease is released in `finally`.

`pnpm test:integration` reported `22 passed (22)`, and the ten repository tests passed unchanged through the new write path.

Refactor: `run` passes a `Round` context (start, deadline, lease factory) to `copyAll`, `recordFailure` and `runWithLease`. This replaced a helper declared after `return` and two duplicate lease factories. A lease lost while recording a failure also returns `lease_lost`. ESLint flagged a void-returning arrow in the test gate helper, which `eslint --fix` braced.

Mutation check: with the uncommitted repository copied to a scratch backup, the ownership check was disabled (`void held`). The takeover test failed (`1 failed | 21 passed (22)`), with the abandoned round returning `completed`. The file was restored from the backup and confirmed identical with `cmp`.

`pnpm verify` passed (`68 passed (68)` unit, `3 passed (3)` architecture, OpenSpec `2 passed, 0 failed`). `pnpm format:check`, `prisma format --check` and `pnpm build` passed. `pnpm test:integration` reported `22 passed (22)`, and coverage stayed at 96.63% lines.

## Protected HTTP operations, composition and OpenAPI

Discovery before the specification: on the unmerged S1-01 branch, `app.use("/api/v1", createAuthenticate(...))` parses `Authorization: Bearer` as a session token and rejects every `/api/v1` request without a valid session. A scheduler secret sent as a bearer token would therefore be refused once S1-01 merges.

The design was changed accordingly:

- The secret travels in `X-Sync-Secret` and is compared in constant time through SHA-256 digests. An unset `SYNC_CRON_SECRET` matches nothing.
- The run route mounts before the session middleware and otherwise delegates to an injected administrator guard.
- Until S1-01, the status route uses a guard that denies every request.
- `spec.md` gained the "Synchronization not configured" and "Trigger reports the round result" scenarios. "Unauthorized invocation" now states 401/403 and no secret disclosure, and the freshness scenario includes the latest attempt.

`openspec validate erp-sync --strict` reported `Change 'erp-sync' is valid`.

Red: `pnpm test src/app/create-app.test.ts` reported `15 failed | 4 passed (19)`. Every new request received `404 "Not Found"` (for example `expected 401 "Unauthorized", got 404 "Not Found"` and `expected 502 "Bad Gateway", got 404 "Not Found"`), because the routes were absent. The tests inject `runRound`, `readStatus`, `requireSession` and `requireAdmin` through `createApp`, so the failure was behavioral without a placeholder module. The cases were:

- status without a session;
- status with and without a previous round;
- run with no secret, a wrong secret, the secret as a bearer token, and an unset server secret;
- run results mapped to 200, 200, 200, 409 and 502;
- an administrator with and without the role;
- a missing ERP address answering 503.

Green:

- **Shared files mirrored from S1-01.** `src/shared/http/problem.ts` (`problemSchema`, validated problem bodies), `src/shared/http/openapi.ts` (registry parameter) and both OpenAPI scripts were copied byte for byte from the S1-01 branch, so that identical changes merge cleanly.
- **Module.** `erp-sync.schemas.ts`, `erp-sync.router.ts` (run and status routers, constant-time secret check, result-to-status mapping, Zod-validated responses) and `erp-sync.openapi.ts`.
- **App layer.**
  - `create-api-contract.ts` builds the OpenAPI document.
  - `create-erp-sync-round.ts` composes the client, repository and service with one clock, a 270-second budget, a 60-second overlap and the documented page size of 20, and answers 503 when the ERP address or key is missing.
  - `createApp` mounts both routers with injectable dependencies.
- **Contract.** `pnpm openapi:generate` added `/api/v1/erp-sync/status`, `/api/v1/erp-sync/run` and the `erpSyncSchedulerSecret` scheme to `openapi.json`.

The app tests reported `19 passed (19)`.

Refactor:

- The test overrides are now typed as `Partial<ErpSyncHttpDependencies>` instead of `Record<string, unknown>`.
- ESLint removed an unnecessary cast on the `createApp` options.

Mutation check: with the router copied to a scratch backup, the run route was opened when no administrator guard exists. The four refusal cases failed (`4 failed | 15 passed (19)`). The router was restored from the backup and confirmed identical with `cmp`.

`pnpm verify` passed (`83 passed (83)` unit, `3 passed (3)` architecture, OpenSpec `2 passed, 0 failed`, `openapi:check`). `pnpm format:check` and `pnpm build` passed. `pnpm test:integration` reported `22 passed (22)`, and `pnpm test:coverage` reported 97.52% lines.

## Local command `pnpm sync:erp`

Specification first: the "Local operator runs synchronization" scenario now states the printed result, the absence of credentials and the exit codes. The new "Local command without ERP configuration" scenario covers missing settings. `design.md` records the script, the shared composition, the exit codes and the fact that the command needs `tsx` and is not meant for the production image. `openspec validate erp-sync --strict` reported `Change 'erp-sync' is valid`.

Red: `src/app/sync-erp-command.integration.test.ts` spawns the real `pnpm sync:erp` against two local stand-ins: a disposable PostgreSQL container and a local HTTP server that mimics the ERP listings and records each request path and `X-Api-Key`. The live ERP is never called. `pnpm test:integration src/app/sync-erp-command.integration.test.ts` reported `2 failed (2)`. Both cases got pnpm's own error instead of the expected output: `expected 'Error: ERR_PNPM_RECURSIVE_EXEC_FIRST_…' to contain 'ERP synchronization completed'` (or `'ERP_API_URL'`), with `Command "sync:erp" not found`.

Green:

- `src/app/run-erp-sync-command.ts` checks `ERP_API_URL` and `ERP_API_KEY`, runs the same `createErpSyncRound` as the HTTP route and prints one line per result. It returns exit code 1 for failed, already running or not configured, and 0 otherwise.
- `scripts/sync-erp.ts` loads `.env`, opens the database and always disconnects.
- `package.json` gained `"sync:erp": "node --import tsx scripts/sync-erp.ts"`.

The command suite reported `2 passed (2)` in 14 s:

- The configured run exited 0 and printed `ERP synchronization completed`. It requested `/v1/clientes`, `/v1/produtos` and `/v1/titulos` with the synthetic key, stored one row of each and recorded a `completed` status.
- The run without `ERP_API_URL` exited 1 after naming the missing setting, made no ERP request and never printed the key.

Environment note: the first Green attempt chained `pnpm exec prettier --write src/app scripts package.json` before the test and stalled past the 10-minute tool limit. The `package.json` edit had not been written, and no process remained. Repeated step by step with timeouts, the command itself finished in 2 s and the suite in 14 s. The stall resembles the pre-commit hook issue with `prettier --write` through pnpm; it is recorded as an observation, not a diagnosis.

Refactor: ESLint flagged a void-returning arrow in the test's server shutdown, which `eslint --fix` braced. No production structure changed.

`pnpm verify` passed (`83 passed (83)` unit, `3 passed (3)` architecture, OpenSpec `2 passed, 0 failed`). `pnpm format:check` and `pnpm build` passed. `pnpm test:integration` reported `24 passed (24)` across three files, and coverage stayed at 97.52% lines.

Tasks 2.5 and 3.5 are now complete. The administrator and session paths are verified through injected guards, because S1-01 is not on `develop`. Wiring its real middleware is a merge-time step recorded in the design.

## Closing gates (block 6)

The base is `develop`, as declared in `CONTRIBUTING.md`; 43 non-generated files changed. The gates ran in CI order on Node v24.21.0 locally, while CI uses Node 22.

| Gate                    | Result                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `pnpm db:generate`      | exit 0, no drift in the committed client                                                                                   |
| `pnpm format:check`     | `All matched files use Prettier code style!`                                                                               |
| `pnpm verify`           | exit 0: `83 passed (83)` unit, `3 passed (3)` architecture, OpenSpec `2 passed, 0 failed`, `openapi:check`, `skills:check` |
| `pnpm test:coverage`    | `83 passed (83)`, 97.52% lines, 89.83% branches                                                                            |
| `pnpm build`            | exit 0                                                                                                                     |
| `pnpm test:integration` | `3 passed (3)` files, `24 passed (24)` tests, 29.7 s                                                                       |
| `pnpm test:container`   | exit 1 after 410 s (environment)                                                                                           |

`pnpm test:container` built both images and started PostgreSQL. `prisma migrate deploy` then applied all seven migrations, from `20261125000000_add_erp_customers` to `20261125000600_add_erp_sync_lease`, and reported `All migrations have been successfully applied.` The API container then failed to start with `Bind for 0.0.0.0:3001 failed: port is already allocated`. Port 3001 belongs to an unrelated local container, `treinamento-crud-server`, which had been up for 17 hours. The script cleaned up its own smoke containers and network. The health check therefore did not run, and the gate must be repeated once port 3001 is free.

`pnpm test:container` was repeated with the owner's approval. The unrelated `treinamento-crud-server` container was stopped to free port 3001 and restarted immediately afterwards, in the same command. The gate exited 0 in 66 s, using the build cache. `prisma migrate deploy` applied the seven migrations and reported `All migrations have been successfully applied.`, and the script reported `Production container smoke test passed.` No smoke containers remained, and `treinamento-crud-server` was running again.

## Review findings (`citi-review-change`, base `develop`)

The review reported five findings. All were addressed:

1. **ERP dates were not validated (high).** A malformed date became an invalid `Date`, rolled back the page and blocked it on every round as `unexpected`.
   - **Red:** three new invalid-payload cases (customer `atualizadoEm: "yesterday"`, product time without an offset, receivable `vencimento: "04/12/2026"`) failed with `expected undefined to be an instance of Error` (`3 failed | 28 passed (31)`).
   - **Green:** `dataCadastro`, `emissao`, `vencimento` and `pagamento` use `z.iso.date()`, and `atualizadoEm` uses `z.iso.datetime({ offset: true })`. The client suite reported `31 passed (31)`.
   - The Swagger gives no `format` for dates, only examples, so `design.md` and `docs/erp-api-contract.md` record the shapes as inferred from those examples.
2. **"Failure during persistence" lacked its recovery half (medium).** The rollback test now drops the injected constraint, saves the same page again and checks that the checkpoint advances and that both the updated and the new customer are present. It passed on its first run, because the behavior already existed.
3. **Tasks 2.2 and 3.2 were open (medium).** Both are marked complete: the client's pagination, incremental filter, authentication and retries are implemented and tested. The synthetic ERP responses live inside the tests rather than in a separate recorded-fixture file under `src/shared/erp/`. A separate file would ship test data in the production build, because `tsconfig.build.json` only excludes `*.test.ts`.
4. **Rollback was undocumented (medium).** `design.md`, `docs/changes/erp-sync.md` and `docs/erp-sync-operations.md` now describe it: disable the scheduler and deploy the previous version. The additive tables stay, and removing them would take a corrective migration.
5. **The service depended on concrete types (low).** `ErpListingClient` and `ErpSyncStore` narrow the client and the repository to what a round uses, and the service declares its own resource union instead of importing the Prisma enum.

The review's observation about logging failed rounds was not implemented, because it would add production code without a test.

Environment: during this work the machine ran out of memory, with 0.5 GB of RAM and 0.2 GB of virtual memory free. `prisma migrate deploy` in the test helper and ESLint aborted with exit 134, and one `pnpm` launch exited 127. The unrelated `treinamento-crud` containers were stopped, and the owner closed applications and restarted Docker Desktop, after which the free virtual memory reached 3.6–4.3 GB. On the rerun, `pnpm typecheck` and the scoped ESLint passed, and `pnpm test:integration` reported `3 passed (3)` files and `24 passed (24)` tests.

## Review finding: mutable ERP pages can omit a customer

Red: `pnpm test src/modules/erp-sync/erp-sync.service.test.ts -t "changing pages omit"` reported `1 failed (1)` with `expected 'completed' not to be 'completed'`. The simulated listing shrinks from three customers to two after page 1, shifting an older customer before the requested next page. The service observes the changed total, still reports completed and advances its incremental boundary. Typecheck and ESLint passed.

The equivalent PostgreSQL integration scenario is in `erp-sync.service.integration.test.ts`. Its first run stopped before executing the test because no container runtime is available (`Could not find a working container runtime strategy`). The Docker CLI also cannot connect to `dockerDesktopLinuxEngine`. The isolated service Red uses an injected repository so the behavior is still reproduced without PostgreSQL; the integration scenario remains to be run when Docker is available.

Green: the service now retains the first page's reported `total` in `sync_state.scan_total` while a resource is in progress. It also checks identifiers repeated within one service invocation. When either signal reveals drift, it atomically resets that resource to page 1 with the same incremental filter, keeps `completed_since` unchanged and reports an interrupted round. The new migration adds the nullable column without changing existing rows. `pnpm test src/modules/erp-sync/erp-sync.service.test.ts` reported `1 passed (1)`: the changed listing interrupted after page 2, and a stable second invocation replayed the missing customer and completed. This detects observable drift; unchanged totals and order changes across invocations can still hide omissions until the ERP ordering or snapshot contract is confirmed.

Green gates: `pnpm verify` passed with 87 unit tests, 3 architecture tests, 2 strict OpenSpec items, OpenAPI and skill checks. `pnpm test:coverage` passed with 97.43% lines and 89.83% branches. `pnpm build` and `pnpm format:check` passed. The first format check found one service file; Prettier formatted it, and the repeated check passed. `git diff --check` passed. The local shell required `COREPACK_HOME=C:\Users\marco\AppData\Local\node\corepack` to use the already cached pnpm 12.5.1; the commands ran on local Node 24.21.0, while repository CI uses Node 22.

PostgreSQL verification is pending. `pnpm test:integration src/modules/erp-sync/erp-sync.service.integration.test.ts` reported `1 failed (1)` at suite setup and `13 skipped (13)`, with `Could not find a working container runtime strategy`; no integration assertion ran. `docker version --format '{{.Server.Version}}'` could not connect to `dockerDesktopLinuxEngine`. Repeat the integration and container gates when the daemon is available.

Refactor: renamed the scan baseline to `expectedTotal`, the IDs on the current page to `pageIds`, and the in-memory set to `seenInRun`; named the two drift signals `totalChanged` and `repeatedId`. This makes the persisted comparison and the in-memory scope explicit without changing the branch, checkpoint or result. `pnpm test src/modules/erp-sync/erp-sync.service.test.ts` reported `1 passed (1)`. `pnpm verify` again passed with 87 unit tests, 3 architecture tests, 2 strict OpenSpec items, OpenAPI and skill checks. `pnpm format:check` passed.

## Review findings: resume priority, legacy checkpoint, cooldown race and transient retry

Specification first: the existing pending-resource, cooldown and transient-retry scenarios cover three findings. A new scenario covers a pre-migration interrupted scan whose saved page is after page 1 but has no retained listing total; the next invocation must replay page 1 with the original filter. `design.md` records why that avoids trusting a checkpoint that cannot detect a changed total, and `tasks.md` tracks the case. `pnpm spec:validate` reported 2 passed, 0 failed.

Red: `pnpm test src/modules/erp-sync/erp-sync.service.test.ts` reported `5 failed | 1 passed (6)`. All failures reached behavior assertions:

- Pending receivables: expected requests beginning with `receivables:2`, but received `customers:1`, `products:1`, then `receivables:2`.
- Legacy checkpoint: expected pages `[1, 2]`, but received `[2]`.
- Cooldown acquired during the lease: expected `cooling_down`, but received `completed`.
- ERP unavailability: expected `completed` after recovery, but received `failed` with kind `unavailable`.
- Transport failure: expected `completed` after recovery, but received `failed` with kind `unexpected`.

The tests call the real service with injected listing and persistence fakes; no production code changed in this Red phase. After removing unnecessary test type assertions and formatting the file, `pnpm typecheck`, `pnpm lint` and `pnpm format:check` passed. The five behavioral failures remained.

An additional edge appeared while reviewing the combined behavior: a detected drift resets the page to 1, but the resource must still be considered pending for priority. The pending-resource scenario and design now say that the active scan marker remains set on such a reset. The resume-order test covers both a later page and page 1 after drift. `pnpm test src/modules/erp-sync/erp-sync.service.test.ts` then reported `6 failed | 1 passed (7)`: both resume-order variants failed on the observed request sequence, while the legacy checkpoint, cooldown and two transient-retry cases retained their assertion failures. `pnpm spec:validate` reported 2 passed, 0 failed, and `pnpm typecheck` passed.

An eighth test checks a service-owned retry after an advertised two-second delay using an injected clock and wait function. `pnpm test src/modules/erp-sync/erp-sync.service.test.ts -t "advertised transient retry delay"` reported `1 failed | 7 skipped (8)` at `expected { status: 'failed', kind: 'unavailable' } to equal { status: 'completed' }`. `pnpm typecheck` and `pnpm lint` passed after the addition.

Green: `copyAll` now reads the three resource states once, runs pending scans first and visits each resource once. A pending scan is recognized by a later page or an active scan marker, which remains set when detected drift resets the page to 1. A legacy checkpoint on a later page with no saved total is replayed from page 1 using its previous filter. After acquiring the lease, the service rereads the retained cooldown and releases the lease if it skips the ERP. Listing failures from temporary ERP unavailability, a transport `TypeError`, or a rate limit with an advertised delay can be retried at most twice at the service layer while the remaining time permits; unsuccessful attempts do not save a page. An injected wait makes the retry delay deterministic in tests.

`pnpm test src/modules/erp-sync/erp-sync.service.test.ts` reported `8 passed (8)`. `pnpm verify` passed with 94 unit tests, 3 architecture tests, 2 strict OpenSpec items, OpenAPI and skill checks. `pnpm format:check`, `pnpm test:coverage` (97.43% lines, 89.83% branches), `pnpm build` and `git diff --check` passed. `docker version --format '{{.Server.Version}}'` still cannot connect to `dockerDesktopLinuxEngine`, so the PostgreSQL integration and container gates remain pending. The PostgreSQL deadline finding is not addressed by this Green and remains open in task 8.2.

Refactor: extracted the unchanged two-retry policy into `listWithRetry`, and replaced the nested resource-selection conditional with an explicit `copyOne` switch. The resource order, retry conditions and delays, deadline checks, checkpoints and round outcomes stayed the same. `pnpm test src/modules/erp-sync/erp-sync.service.test.ts` reported `8 passed (8)`. After the refactor, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm verify` (94 unit tests, 3 architecture tests, 2 strict OpenSpec items, OpenAPI and skill checks), `pnpm test:coverage` (97.43% lines) and `pnpm build` passed.

Docker availability was checked again for the PostgreSQL gate. Launching the installed Docker Desktop executable in the background exited without a running daemon. `docker desktop status` reported that Docker Desktop is not running, and `docker desktop start` failed because the `SOFTWARE\\Docker Inc.\\Docker Desktop` registry key is missing. No integration or container assertion ran in this phase.

## Review finding: HTTP-date Retry-After

Specification first: RFC 9110 defines `Retry-After` as delay seconds or an HTTP date, and requires recipients to accept IMF-fixdate, RFC 850 and asctime dates. The change spec now states that a past valid date creates zero future delay and a malformed value creates no invented delay or cooldown. The design requires UTC interpretation, the injected clock and validation against arbitrary date strings. `pnpm spec:validate` reported 2 passed, 0 failed.

Red: `pnpm test src/shared/erp/erp-client.test.ts -t "HTTP-date"` reported `6 failed | 35 skipped (41)`. Three future-date formats failed with `ErpRequestError` on the first 429 instead of retrying after two seconds; a ten-minute future date returned `retryAfterMs: undefined` instead of `600000`; elapsed dates on 429 and 503 failed instead of retrying with zero delay. `pnpm test src/modules/erp-sync/erp-sync.service.test.ts -t "HTTP-date cooldown"` reported `1 failed | 8 skipped (9)` at `expected null to deeply equal 2026-11-25T12:10:00.000Z`, demonstrating that the unparsed date is not retained across service invocations. Six malformed-value cases already passed because the existing client declines nonnumeric headers; they constrain the new parser against ISO strings, non-GMT zones, impossible dates and mismatched weekdays. `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and `git diff --check` passed. No production code changed in this Red phase.

The RFC 850 year rule has a separate Red case. With an injected clock on 2026-11-26, `Wednesday, 25-Nov-76 12:00:00 GMT` is less than fifty years ahead and therefore means 2076, not 1976. `pnpm test src/shared/erp/erp-client.test.ts -t "RFC 850 two-digit"` reported `1 failed | 43 skipped (44)` at `retryAfterMs: undefined` instead of `1577836800000`.

Green in progress: the client now parses IMF-fixdate, RFC 850 and asctime in UTC, validates the date and weekday, applies the RFC 850 fifty-year rule and computes delay from the injected clock. The narrow commands `pnpm test src/shared/erp/erp-client.test.ts -t "HTTP-date"`, `-t "RFC 850 two-digit"`, `pnpm test src/modules/erp-sync/erp-sync.service.test.ts -t "HTTP-date cooldown"` and the malformed-header cases passed. Typecheck and lint passed; Prettier formatted the client. During the standards review, RFC 9110's permitted leap second (`23:59:60`) exposed an untested case that the current parser rejects. The new OpenSpec scenario was validated (`2 passed, 0 failed`). The cycle pauses for a leap-second Red before Green completion; the full gates have not run for this implementation yet.

Leap-second Red: `pnpm test src/shared/erp/erp-client.test.ts -t "leap second"` reported `3 failed | 44 skipped (47)`. IMF-fixdate, RFC 850 and asctime each returned an `ErpRequestError` after the first 429 instead of waiting one second and retrying. The injected clock was `2016-12-31T23:59:59Z`, and each header represented the following UTC leap second. Typecheck, lint and formatting passed; only the test file changed after the OpenSpec update.

A seventh malformed-value case rejects `12:00:60`, because a UTC leap second is only valid at the end of the day. `pnpm test src/shared/erp/erp-client.test.ts -t "malformed Retry-After"` reported `7 passed | 41 skipped (48)` before the production change.

Green completed: a `23:59:60` timestamp is validated on its original UTC calendar day, then represented as the following second for retry timing. The same normalization is applied when resolving an RFC 850 two-digit year. `pnpm test src/shared/erp/erp-client.test.ts -t "leap second"` reported `3 passed | 45 skipped (48)`. The full client and service files reported `48 passed (48)` and `9 passed (9)` respectively. `pnpm verify` passed with 112 unit tests, 3 architecture tests, 2 strict OpenSpec items, OpenAPI and skill checks. `pnpm format:check`, `pnpm test:coverage` (97.41% lines, 92.07% branches) and `pnpm build` passed. No PostgreSQL behavior changed in this cycle; the unavailable Docker daemon still prevents the outstanding integration and container gates for the broader change.

Refactor: extracted the repeated UTC date construction into `utcDate`, named the leap-second millisecond offset once, and named the expected weekday before validation. No parsing rule or retry outcome changed. `pnpm test src/shared/erp/erp-client.test.ts` reported `48 passed (48)`. `pnpm verify` again passed with 112 unit tests, 3 architecture tests, 2 strict OpenSpec items, OpenAPI and skill checks. `pnpm format:check`, `pnpm test:coverage` (97.45% lines, 91.91% branches) and `pnpm build` passed. The verification base is `develop`, the daily integration branch declared in `CONTRIBUTING.md`. The current uncommitted diff affects HTTP date parsing and tests, so no new PostgreSQL or container gate is required for this slice. The branch's earlier migration and Docker changes still require their blocked integration and container gates before final handoff.

## Review findings: database deadline and unrepresentable Retry-After (Red in progress)

Specification first: an unrepresentable numeric Retry-After must retain the rate-limited failure kind without an invalid wait or cooldown. The existing database-deadline scenario covers connection, lock, read and write waits. The design now calls for a bounded driver connection wait, deadline-derived transaction limits and transaction-local PostgreSQL statement and lock limits. `pnpm spec:validate` reported `2 passed, 0 failed`.

Red for Retry-After: `pnpm test src/shared/erp/erp-client.test.ts -t 'Retry-After delay'` reported `2 failed | 2 passed | 46 skipped (50)`. An overflowing decimal produced `retryAfterMs: Infinity`; a value beyond the JavaScript Date range produced `9007199254740991000`; both were expected to have no usable delay. `pnpm test src/modules/erp-sync/erp-sync.service.test.ts -t 'invalid cooldown'` reported `1 failed | 9 skipped (10)` because the service recorded `Date { NaN }` as `cooldownUntil`. All three failures reached behavioral assertions.

Red for connection acquisition: a local TCP server accepts the PostgreSQL connection but sends no handshake response. `pnpm test src/shared/database/create-database.test.ts` reported `1 failed (1)` at `expected 'late' to be 'rejected'` after the two-second observation window. The test destroys the socket and disconnects the client in `finally`, so no database service or Docker daemon is needed.

A PostgreSQL integration test now holds a row lock while the second customer page is saved. It expects the round to finish within its short budget, leave the first page and checkpoint committed, and leave the locked row unchanged after the lock is released. `pnpm test:integration src/modules/erp-sync/erp-sync.service.integration.test.ts -t 'PostgreSQL lock'` could not run the assertion: Testcontainers failed in suite setup with `Could not find a working container runtime strategy`; all 14 tests were skipped. This is an environment block, not a passing or failing behavioral result. The scenario still requires execution against PostgreSQL before this Red item can be called fully verified.

After test-only cleanup, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm spec:validate` and `git diff --check` passed. No production code changed in this Red phase.

Green available evidence: the ERP client now declines numeric Retry-After delays that are not safe integer milliseconds or cannot form a valid future JavaScript Date. The database factory limits connection acquisition to one second. The sync service passes its absolute round deadline to status reads, lease acquisition, state reads and page writes; the repository bounds each of those operations to the remaining time and at most five seconds, with Prisma transaction wait/timeout plus transaction-local PostgreSQL statement and lock limits. Outcome recording and lease release receive a short cleanup window after the round deadline. The service also checks the deadline before reporting completion and rejects invalid cooldown dates defensively.

The same narrow commands that failed in Red now passed: `pnpm test src/shared/erp/erp-client.test.ts -t 'Retry-After delay'` reported `4 passed | 46 skipped (50)`; `pnpm test src/modules/erp-sync/erp-sync.service.test.ts -t 'invalid cooldown'` reported `1 passed | 9 skipped (10)`; `pnpm test src/shared/database/create-database.test.ts` reported `1 passed (1)`. The full service unit file reported `10 passed (10)`. `pnpm verify` passed with 116 unit tests, 3 architecture tests, 2 strict OpenSpec items, OpenAPI and skill checks. `pnpm test:coverage` passed with 98.74% lines and 93.2% branches over the configured coverage scope; `pnpm build`, `pnpm lint` and `git diff --check` passed. The lock integration assertion has still not run because Docker is unavailable, so the PostgreSQL cancellation and partial-page guarantee remain unverified in this environment.

Refactor: named the repository's maximum operation and lock wait values, gave the calculated lock wait its own variable, and aligned the lease query's SQL indentation with the other queries. Named the service's cleanup grace once. The deadline values, PostgreSQL commands, retry decisions, persistence order and outcomes did not change. `pnpm test src/shared/database/create-database.test.ts src/shared/erp/erp-client.test.ts src/modules/erp-sync/erp-sync.service.test.ts` reported `3 passed (3)` files and `61 passed (61)` tests; `pnpm typecheck` passed. `pnpm verify` again passed with 116 unit tests, 3 architecture tests, 2 strict OpenSpec items, OpenAPI and skill checks. `pnpm test:coverage` reported 98.74% lines and 93.2% branches; `pnpm build` passed. A format check run concurrently with verification encountered short-lived generated `_tmp_*` files and exited 2; the repeated, sequential `pnpm format:check` reported `All matched files use Prettier code style!` and exited 0. `git diff --check` passed.

The PostgreSQL gates remain blocked: `docker version --format '{{.Server.Version}}'` could not connect to `dockerDesktopLinuxEngine`; both configured Docker contexts lacked their named pipes, no alternative container command was installed, and localhost port 5432 did not accept a connection. The new integration test has not run its behavioral assertion. Repeat it and the container gate when a local runtime is available before final handoff.

Docker was started by the operator later in the same session. The isolated terminal initially returned permission denied for the named pipe; the approved Docker access reported server version `29.9.2`. `pnpm test:integration src/modules/erp-sync/erp-sync.service.integration.test.ts -t 'PostgreSQL lock'` then reported `1 passed | 13 skipped (14)`: the real row lock was canceled within the test's short round window, the first page and checkpoint survived, and the locked row remained unchanged after release.

The first full `pnpm test:integration` found two tests whose synthetic clock advanced on its second invocation. Deadline-aware repository reads now invoke that clock before scanning, so those fixtures expired before the database status read; the failure was `ERP sync database deadline exceeded`, not a failed persistence or cancellation assertion. The fixtures now advance the clock after the second status read, the exact event preceding a scan, while keeping the original no-request, interrupted-outcome and last-success assertions. `pnpm test:integration src/modules/erp-sync/erp-sync.service.integration.test.ts -t 'round budget|last success'` reported `4 passed | 10 skipped (14)`. The repeated full `pnpm test:integration` reported `Test Files 3 passed (3)`, `Tests 26 passed (26)` against disposable PostgreSQL 17. It also emitted Node's `DEP0190` warning from the existing child-process invocation; no test failed.

Before `pnpm test:container`, no container with the script's `node-boilerplate-smoke` names existed and port 3001 had no listener. The command exited 0: the Node 22 production image built, `prisma migrate deploy` applied all eight ERP migrations through `20261125000700_add_erp_scan_total` and reported `All migrations have been successfully applied.`, and the script reported `Production container smoke test passed.` Its temporary containers were absent afterwards.

The public DistriLux ERP API Swagger UI at `https://pta-erp-api.onrender.com/docs/` was inspected again on 2026-11-25. Its embedded OpenAPI version is still `3.3.0`; the three listing operations declare `pagina`, `tamanho` and their filters, but no ordering parameter, cursor or snapshot contract. The executable drift checks therefore detect only observable changes; completeness under concurrent reorderings with an unchanged total still requires an ERP-owner guarantee or a separate reconciliation strategy.

## Customer seller history (manager review of 2026-11-26)

Context: at the kickoff of 2026-11-25 the client decided that when a customer moves to another seller, the former seller keeps seeing the history of the period they served. That changes RN-08 and requires the periods to be kept, while the copy used to overwrite the seller. This slice records the history only. The visibility rule for the new seller depends on a client confirmation that the PM is seeking, so it is not built.

Branch update first: `develop` (`801def3`, with S1-01 and S1-12) was merged into the branch as `7715367` and pushed with the owner's approval.

- The 17 conflicts were resolved by keeping both sides. The generated Prisma client and `openapi.json` were regenerated from the merged schema and contract.
- The run route mounts before S1-01's session middleware, and the status route after it.
- The ERP ADR was renumbered from 0001 to 0003, because `develop` already holds ADR-0001 and ADR-0002 for S1-01.
- Before the merge, `83ae613` passed typecheck, 155 unit tests and 26 integration tests.

Each point of Bruno's change request was then confirmed on the merge commit. The scan-drift, pending-resource, cooldown-after-lease, transient-retry, HTTP-date and PostgreSQL-deadline tests passed: 62 unit and 14 service integration tests.

Specification first: `spec.md` gained "Customer seller history" with four scenarios: the customer moves to another seller, the same page is replayed, a page with a seller change fails, and a customer is copied for the first time. `design.md` records the `customer_seller_changes` table, with no foreign key to `customers` and a unique key on `customer_code` and `erp_changed_at`, and the alternatives rejected. `openspec validate erp-sync --strict` reported `Change 'erp-sync' is valid`.

Red: `pnpm test:integration src/modules/erp-sync/erp-sync.repository.integration.test.ts -t "customer seller history"` reported `4 failed | 10 skipped (14)`, each with `repository.findSellerChanges is not a function`.

Green:

- **Database.** The additive migration `20261126000000_add_customer_seller_changes`, generated from the schema at HEAD, followed by `pnpm db:generate`.
- **Repository.** `saveCustomers` keeps its signature. It reads the stored sellers of the page in one query, inserts a change for each customer whose seller differs, and upserts the customer, inside the page transaction. The detection time comes from the repository clock. The new `findSellerChanges` returns a customer's changes in order.
- **Tests.** The service integration cleanup now also deletes `customer_seller_changes`.

The same command reported `4 passed | 10 skipped (14)`.

Mutation checks were run on a scratch backup of the uncommitted repository, restored after each one and confirmed identical with `cmp`:

- Writing the change outside the page transaction failed `records no change when the page that carries it fails`.
- A condition that always records a change failed all four history tests. It also caught the first-time customer, because the mutated condition was broader than intended.

After restoration, the repository suite reported `14 passed (14)`.

Gates:

- `pnpm format:check` passed.
- `pnpm verify` passed, with `176 passed (176)` unit tests in 18 files, `3 passed (3)` architecture tests and OpenSpec `3 passed, 0 failed`.
- `pnpm test:integration` reported `57 passed (57)` in 5 files.
- `pnpm test:coverage` reported 95.02% statements and 96.64% lines.
- `pnpm build` passed.

The unit and architecture counts reported right after the merge (215 and 6) were inflated, because Vitest also collected the tests of an unrelated nested worktree, which has since been removed.

Open question (for Lucas, through the PM): `docs/erp-api-contract.md` does not guarantee that the ERP updates `atualizadoEm` when only the seller changes. Without that guarantee, incremental rounds may never see a seller change, and the history would only fill on full scans.

`pnpm test:container` exited 0 in 57 s. `prisma migrate deploy` applied all eleven migrations in order, the two from S1-01 and the nine for synchronization ending with `20261126000000_add_customer_seller_changes`, and reported `All migrations have been successfully applied.` The script then reported `Production container smoke test passed.`

## S1-01 guards after the merge with develop

A review of the merged branch found that `createApp` still used the pre-S1-01 placeholder `denyWithoutSession` as the status guard and set no administrator guard. In production, a user signed in through S1-01 got 401 on `GET /api/v1/erp-sync/status`, and an administrator could not start a round without the scheduler secret. The tests passed only because they injected `requireSession: allow` and `requireAdmin: allow`. The specification already required both behaviors ("Authorized invocation", "Signed-in user checks freshness"), so it did not change.

Red: in `src/app/create-app.test.ts`, the two status tests stopped injecting a guard and the database double gained a role. `pnpm exec vitest run src/app/create-app.test.ts` reported `4 failed | 28 passed (32)`: the two status tests and an S1-01 administrator starting a round each expected 200 and got 401, and an S1-01 seller expected 403 and got 401.

Green: `createApp` composed S1-01. The status guard became `requireRole("SELLER", "MANAGER", "FINANCE", "ADMIN")`, after the global session middleware. The administrator guard runs S1-01's `authenticate` and then `requireRole("ADMIN")`, because the run route mounts before that middleware. `authorizeRun` now returns the guard's promise, so Express 5 forwards an asynchronous 401 or 403 to the problem handler. The same command reported `32 passed (32)`. Mutation checks, each restored afterwards: dropping that `return` left unhandled rejections that failed the run; requiring `ADMIN` on the status route failed 2 tests.

Refactor: the composition moved from `create-app.ts` to `src/app/create-erp-sync-http.ts`, next to `create-erp-sync-round.ts`; `createApp` only creates `authenticate`, merges the test overrides and mounts the routers. `32 passed (32)` before and after; lint passed.

Second cycle, OpenAPI. Red: "documents the session security of the ERP synchronization routes" failed with `expected undefined to deeply equal [ { bearerAuth: [] } ]`. Green: `registerErpSyncOpenApi` receives the session scheme name from `src/app/create-api-contract.ts` (a module does not import another module); the status route declares `bearerAuth` and the run route `erpSyncSchedulerSecret` or `bearerAuth`. `pnpm openapi:check` failed before `pnpm openapi:generate` and passed after; `create-app.test.ts` reported `33 passed (33)`. No refactor was needed.

Gates:

- `pnpm format:check` passed.
- `pnpm verify` passed, with `179 passed (179)` unit tests in 18 files, `3 passed (3)` architecture tests, OpenSpec `3 passed, 0 failed` and the OpenAPI check.
- `pnpm test:coverage` reported 94.56% statements, 90.87% branches and 96.4% lines.
- `pnpm build` passed.
- `pnpm test:integration` reported `57 passed (57)` in 5 files.

## Migration order after the merge with develop

Session of 2026-11-26 afternoon, on Node 22.23.2 (the CI version), starting from `136bc93`. The owner confirmed that no shared database (Vercel preview, staging Supabase or production) had applied any migration of this branch, including `20261126000000_add_customer_seller_changes`. `origin/main` has no migrations.

Baseline on `136bc93` before any change: `pnpm format:check`, `pnpm build`, `pnpm test:integration` (`Test Files 5 passed (5)`, `Tests 57 passed (57)`) and `pnpm test:container` passed. `pnpm verify` and `pnpm test:coverage` failed on one S1-01 unit test, `auth.service.test.ts > rounds the remaining window up and expires it at fifteen minutes`, with `Error: Test timed out in 5000ms.` (`1 failed | 178 passed (179)`). Run alone, the file failed on Node 22 (49.7 s) and passed on Node 24 (24.7 s); on Node 22 with `--testTimeout=20000` it passed 10 of 10. Each login in that file derives a real scrypt key (N = 32768, p = 3), which is slower on Node 22 on the Windows development machine. The PR's CI (Node 22.23.2 on Linux) was green on `136bc93`. The owner chose to record it and continue; the code belongs to S1-01 and was not changed.

The S1-01 migrations end at `20261125000000_add_login_attempts`, which shared its timestamp with this change's first migration. The nine synchronization folders were renamed with `git mv`, the seller-history migration first so that its old name was free: `20261126000000_add_customer_seller_changes` → `20261126000800_add_customer_seller_changes`, then `20261125000000_add_erp_customers` … `20261125000700_add_erp_scan_total` → `20261126000000_add_erp_customers` … `20261126000700_add_erp_scan_total`. `git diff --cached -M100% --name-status -- prisma/migrations` listed nine `R100` lines: the SQL is byte-identical. Older entries above keep the former names as history.

After the rename, `pnpm test:integration` reported `Test Files 5 passed (5)`, `Tests 57 passed (57)`, and `pnpm test:container` reported `11 migrations found in prisma/migrations`, applied in order from `20261124000000_add_user_authentication` to `20261126000800_add_customer_seller_changes`, then `All migrations have been successfully applied.` and `Production container smoke test passed.`

## Resumed scan sees a changed total

Scenario "Resumed scan sees a changed total", added to the specification first. The behavior already existed: the service compares each page total with the `scanTotal` saved with the checkpoint and resets the scan to page 1 without advancing the completed boundary. The test is a characterization test.

Red: `restarts a resumed scan whose listing total changed since the saved page` resumes customers from page 2 with a saved total of 3 while the ERP now reports 2. `pnpm test src/modules/erp-sync/erp-sync.service.test.ts -t "resumed scan whose listing total changed"` reported `Tests 1 passed | 10 skipped (11)`, as expected for characterization.

Mutation: replacing `let expectedTotal = state?.scanTotal ?? null;` with `let expectedTotal: number | null = null;` in `erp-sync.service.ts` made the same command fail with `AssertionError: expected { status: 'completed' } to deeply equal { status: 'interrupted' }` (`1 failed | 10 skipped (11)`). The mutation was reverted with `git checkout` and `git diff` of the service was empty.

Green: no production code was needed; the same command reported `1 passed | 10 skipped (11)`. Refactor: none; `pnpm test src/modules/erp-sync/erp-sync.service.test.ts` reported `Tests 11 passed (11)`, and Prettier and ESLint passed on the file.

## S1-01 guards against PostgreSQL

The S1-01 guard composition (see "S1-01 guards after the merge with develop") was only exercised with a database double. `src/app/erp-sync-access.integration.test.ts` now runs `createApp` against a migrated PostgreSQL 17 with real users and sessions (43-character base64url tokens stored as SHA-256 digests) and no ERP configuration. It covers "Signed-in user checks freshness", "Anonymous status request", "Authorized invocation" and "Unauthorized invocation": a seller reads the status (200), an anonymous status request gets 401, an administrator without the scheduler secret passes the guard and gets 503 because the ERP is not configured, a seller gets 403 on the run route, and an anonymous run request gets 401 within two seconds.

Red: `pnpm test:integration src/app/erp-sync-access.integration.test.ts` reported `Tests 5 passed (5)`: characterization of existing behavior. Each test was then proved with a temporary mutation, reverted with `git checkout` and checked with an empty `git diff`:

- Status guard requiring `ADMIN`: `lets a signed-in seller read the synchronization status` failed with `expected 200 "OK", got 403 "Forbidden"`.
- Administrator guard without S1-01's `authenticate`: the administrator test failed with `expected 503 "Service Unavailable", got 401 "Unauthorized"` and the seller run test with `expected 403 "Forbidden", got 401 "Unauthorized"`.
- Administrator guard accepting any signed-in role: `refuses the run route to a signed-in seller` failed with `expected 403 "Forbidden", got 503 "Service Unavailable"`.
- Run router dropping the guard's `return`: the seller run test timed out at 120000 ms, the anonymous run test failed with `Timeout of 2000ms exceeded`, and Vitest reported unhandled rejections carrying 401 and 403 problems.
- Status route without a guard and mounted before the session middleware: `refuses the synchronization status to an anonymous caller` failed with `expected 401 "Unauthorized", got 200 "OK"`. Moving the mount alone would not reach that test, because the route guard still denies a caller without a user.

Green: no production code was needed; the same command reported `Tests 5 passed (5)`. Refactor: the two signed-in run requests gained `.timeout(2_000)`, so a hanging guard fails in two seconds instead of the 120-second suite limit; `Tests 5 passed (5)`, and Prettier, ESLint and `pnpm typecheck` passed.

## Gates after the migration order, resumed-drift and guard slices

Run on 2026-11-26 on `adc7e83` with Node 22.23.2:

- `pnpm db:generate` left `src/shared/database/generated` unchanged.
- `pnpm format:check` reported `All matched files use Prettier code style!`.
- `pnpm verify` passed: `Test Files 18 passed (18)`, `Tests 180 passed (180)`, architecture `3 passed (3)`, OpenSpec `Totals: 3 passed, 0 failed (3 items)`, the OpenAPI check and the skill checks. The S1-01 scrypt test did not time out in this run; its duration depends on the machine load.
- `pnpm test:coverage` passed with 180 tests: 94.56% statements, 90.87% branches, 94.25% functions and 96.4% lines.
- `pnpm build` passed.
- `pnpm test:integration` reported `Test Files 6 passed (6)`, `Tests 62 passed (62)`.
- `pnpm test:container` reported `11 migrations found`, `All migrations have been successfully applied.` and `Production container smoke test passed.`
- `git diff --check origin/develop...HEAD` exited 2 only for files that must not be edited by hand: trailing spaces in comments of the Prisma-generated client and a blank line at the end of four migration files. Outside those paths it exited 0. The generated files on `develop` show the same pattern, and CI does not run this check.

## Self-review findings (`citi-review-change`, base `origin/develop`)

The review of `14fd961` against `AGENTS.md` §Code Review Rules, the pull request checklist, the architecture configuration and the specification reported four findings. The owner chose to fix the first and third through TDD, document the second and keep the fourth as an open point:

1. A second seller change carrying the same `atualizadoEm` violated the unique key on (`customer_code`, `erp_changed_at`) and rolled back the whole customer page; every later round would fail on the same page. ADR-0004 already described insert-or-skip, while the code used a plain insert and the design said the key "rejects" a duplicate.
2. The one-second database connection limit in `src/shared/database/create-database.ts` applies to every route, including S1-01 sign-in, `/api/v1/auth/me` and `/health/ready`, which was documented only for synchronization. Now recorded in ADR-0003 and the change summary as an open point with the S1-01 owner; no code change.
3. The local command had no test for exit code 1 after a failed round or while another round runs, nor for the cooldown message.
4. "Quota wait exceeds remaining time" is tested with the 429 on the first request only, not after a saved page. Kept as an open point.

## Second seller change with the same ERP modification time

Specification first: the "Customer seller history" requirement gained "Second seller change with the same ERP modification time", and the design now says insert-or-skip, as ADR-0004 does. `pnpm spec:validate` reported `Totals: 3 passed, 0 failed (3 items)`.

Red: `saves a second seller change that carries the same ERP modification time` saves customer C0306 with seller V01, then V02 at T1, then V03 at the same T1 with a checkpoint. `pnpm test:integration src/modules/erp-sync/erp-sync.repository.integration.test.ts -t "same ERP modification time"` failed with `AssertionError: promise rejected "PrismaClientKnownRequestError{ …(7) }" instead of resolving`, caused by `Unique constraint failed on the constraint: customer_seller_changes_customer_code_erp_changed_at_key` (`P2002`); `1 failed | 14 skipped (15)`.

Green: `saveCustomers` writes the change with `createMany({ data: [change], skipDuplicates: true })`, which PostgreSQL runs as `INSERT … ON CONFLICT DO NOTHING` inside the page transaction. The same command reported `1 passed | 14 skipped (15)`, and `-t "customer seller history"` reported `5 passed | 10 skipped (15)`.

Refactor: the page's changes are collected in the loop and written with one `createMany` after it, in the same transaction. `-t "customer seller history"` reported `5 passed | 10 skipped (15)`, the whole repository file `15 passed (15)`, and the real lock test (`erp-sync.service.integration.test.ts -t "PostgreSQL lock"`) `1 passed | 13 skipped (14)`; lint and typecheck passed.

## Local command exit codes

Scenario "Local operator runs synchronization". The behavior already existed, so the tests are characterization tests. `src/app/sync-erp-command.integration.test.ts` runs `pnpm sync:erp` as a child process against a local fake ERP and a migrated PostgreSQL; the fake ERP now answers 401 to any key other than the synthetic one.

Red: three new tests. A rejected key prints `ERP synchronization failed (rejected_credentials).`, never prints the key and exits 1. A live lease prints `ERP synchronization skipped: another round is running.`, makes no ERP request and exits 1. A retained cooldown prints the cooldown end, makes no ERP request and exits 0. `pnpm test:integration src/app/sync-erp-command.integration.test.ts` reported `Tests 5 passed (5)`.

Mutations of the exit-code expression in `src/app/run-erp-sync-command.ts`, each reverted with `git checkout` and checked with an empty `git diff`:

- `failed` exiting 0: `exits with a failure code and the failure kind when the ERP rejects the key` failed with `expected +0 to be 1`.
- `already_running` exiting 0: `exits with a failure code while another round holds the lease` failed with `expected +0 to be 1`.
- `cooling_down` exiting 1: `exits successfully and reports the end of a retained rate-limit cooldown` failed with `expected 1 to be +0`.

Green: no production code was needed; `Tests 5 passed (5)`. Refactor: none; `5 passed (5)`, and ESLint, Prettier and typecheck passed. `interrupted` exiting 0 is not covered, because it would require exhausting the 270-second budget inside the child process.

## Gates after the self-review fixes

Run on 2026-11-26 on `4b9a6d0` with Node 22.23.2. `origin/develop` was still `801def3`, with the same two migrations.

- `pnpm db:generate` left `src/shared/database/generated` unchanged.
- `pnpm format:check` reported `All matched files use Prettier code style!` for the repository.
- `pnpm verify` passed: `Tests 180 passed (180)`, architecture `3 passed (3)`, OpenSpec `Totals: 3 passed, 0 failed (3 items)`, the OpenAPI check and the skill checks.
- `pnpm test:coverage` passed: 94.56% statements, 90.87% branches, 94.25% functions and 96.4% lines.
- `pnpm build` passed.
- `pnpm test:integration` first reported `1 failed | 65 passed (66)`: S1-01's `answers twenty simultaneous sign-ins from one address without a server error` received 500 responses. No S1-01 file changed in this session; the likely cause is the one-second connection limit under machine load (self-review finding 2). The file alone then reported `9 passed (9)`, and the full suite `Test Files 6 passed (6)`, `Tests 66 passed (66)`.
- `pnpm test:container` first applied all eleven migrations and then exited 13 with an unsettled `fetch("http://127.0.0.1:3001/health/ready")`, leaving its containers running. The second run cleaned them up and reported `11 migrations found`, `All migrations have been successfully applied.` and `Production container smoke test passed.`
- `git diff --check origin/develop...HEAD`, outside the Prisma-generated client and the migration files, exited 0.

## Second review: full customer reads and the history unique key

Bruno's change request of 2026-11-26 (16:00 UTC, before this session's first push) asked for three items. The analysis against `b1a7bae` found: customers were still read with `atualizadoDesde` (not covered); the unique key no longer blocked rounds since `d82c2a3`, but a change and its reversal with the same `atualizadoEm` lost the second row (partially covered); and the proposal and tasks already described the seller history but not the migration names (mostly covered). The owner chose to drop the unique key and to read every customer on each round while products and receivables stay incremental.

Specification first (`dab6ee4`): "Every round reads all customers", "Seller change without a new ERP modification time", the revised "Later round receives an update twice" and "Second seller change with the same ERP modification time" (A → B → A keeps both changes); the design, the proposal (with both migration names) and tasks §12. `pnpm spec:validate` reported `Totals: 3 passed, 0 failed (3 items)`.

### Full customer reads

Red:

- `reads every customer without a modification filter after a completed round` (`erp-sync.service.test.ts`) failed: expected `customers:1:undefined`, received `customers:1:2026-11-24T12:00:00.000Z`; `1 failed | 11 skipped (12)`.
- `records a seller change whose ERP modification time did not change` (`erp-sync.service.integration.test.ts`, with a fake ERP that applies `atualizadoDesde` like the real one) failed with `expected { sellerCode: 'V01' } to deeply equal { sellerCode: 'V02' }`; `1 failed | 14 skipped (15)`.

Green: `copyResource` takes the scan mode; customers request no `atualizadoDesde` and finish with `updatedSince: null`, while products and receivables keep the incremental filter. Two existing tests changed with the specification: `restarts a resumed scan whose listing total changed since the saved page` now uses a customer state without a filter, and `uses the prior round boundary with overlap and replays an incremental update` expects `[null, boundary, boundary]` in the second round. Both new tests passed, `erp-sync.service.test.ts` reported `12 passed (12)`, `erp-sync.service.integration.test.ts` `15 passed (15)` and `pnpm test` `181 passed (181)`.

Refactor: the boolean became `ScanMode = "incremental" | "full"`, with a comment on why customers are read in full. `12 passed (12)` and, after Docker Desktop was restarted by the operator, `15 passed (15)`; lint and typecheck passed. Commit `862b69f`.

### Dropping the history unique key

Red:

- `records both changes when a seller change is reverted with the same ERP modification time` replaced the V01 → V02 → V03 test, because the scenario changed. It failed with `expected [ [ 'V01', 'V02' ] ] to deeply equal [ [ 'V01', 'V02' ], [ 'V02', 'V01' ] ]`.
- `keeps seller changes without a unique key other than the primary key` failed because `customer_seller_changes_customer_code_erp_changed_at_key` still existed.
- `pnpm test:integration src/modules/erp-sync/erp-sync.repository.integration.test.ts -t "seller change"` reported `2 failed | 14 skipped (16)`.

Green: `@@unique([customerCode, erpChangedAt])` became `@@index([customerCode])`. `prisma migrate diff --from-schema <HEAD schema> --to-schema prisma/schema.prisma --script` produced `20261126000900_drop_customer_seller_change_unique_key` with `DROP INDEX "customer_seller_changes_customer_code_erp_changed_at_key";` and `CREATE INDEX "customer_seller_changes_customer_code_idx" ON "customer_seller_changes"("customer_code");`; `20261126000800` was not touched. `pnpm db:generate` changed two generated files. `saveCustomers` writes the page's changes with a plain `createMany`. Typecheck passed; the Red command reported `2 passed | 14 skipped (16)`, `-t "customer seller history"` `5 passed | 11 skipped (16)` and the whole file `16 passed (16)`.

Refactor: no code change; Prettier, ESLint and `prisma format` passed, `pnpm db:generate` produced no further difference and the file reported `16 passed (16)`. Commit `15929df`.

### Gates after the second review

Run on 2026-11-26 on `15929df` with Node 22.23.2; `origin/develop` was still `801def3`, with the same two migrations.

- `pnpm db:generate` left the generated client unchanged.
- `pnpm verify`: typecheck, lint, architecture `3 passed (3)`, OpenSpec `Totals: 3 passed, 0 failed (3 items)`, the OpenAPI check and the skill checks passed; the unit run reported `1 failed | 180 passed (181)` because S1-01's scrypt test `rounds the remaining window up and expires it at fifteen minutes` timed out at 5 s under load. `pnpm exec vitest run src/modules/auth/auth.service.test.ts --testTimeout=20000` reported `10 passed (10)`.
- `pnpm test:coverage` failed on the same file (two scrypt tests at 5 s); `pnpm exec vitest run --coverage --exclude '**/*.integration.test.ts' --testTimeout=20000` reported `181 passed (181)` with 94.56% statements, 91% branches, 94.25% functions and 96.4% lines.
- `pnpm build` passed.
- `pnpm test:integration` reported `Test Files 6 passed (6)`, `Tests 68 passed (68)`.
- `pnpm test:container` first applied all twelve migrations and stopped on a hung `/health/ready` request (exit 13); the second run reported `12 migrations found`, `All migrations have been successfully applied.` and `Production container smoke test passed.`
- `git diff --check origin/develop...HEAD`, outside the generated client and the migration files, exited 0.

## Third review (Antonio, 2026-11-26)

Run with Node 24.12.0 after merging `develop` (`2e762b1`, merge `05fe9d6`). Baseline: 181 unit and 68 integration tests.

- Database connection wait. Red `e662845`: `pnpm exec vitest run src/shared/config/env.test.ts src/shared/database/create-database.test.ts` reported `8 failed | 22 passed (30)`. Green `5c52a35`: `30 passed (30)`, typecheck passed. No refactor.
- HTTPS and scheduler secret. Red `abf0d83`: `pnpm exec vitest run src/shared/config/env.test.ts` reported `3 failed | 33 passed (36)`. Green `762f94e`: `36 passed (36)`, typecheck passed. No refactor.
- Gateway errors. Red `22d9733`: `pnpm exec vitest run src/shared/erp/erp-client.test.ts src/modules/erp-sync/erp-sync.service.test.ts` reported `4 failed | 62 passed (66)`. Green `5bb0d6a`: `66 passed (66)`. No refactor.
- Round logs. Red `350a8ff`: the service file reported `8 failed | 14 passed (22)` and the command test `-t "logs the round result"` `1 failed | 5 skipped (6)`. Green `32c8dc1`: `22 passed (22)`, `1 passed | 5 skipped (6)`, typecheck and lint passed, `pnpm test` `208 passed (208)`. Refactor: Prettier only.
- Lease release. Red `3199487`: `1 failed | 22 passed (23)` with `timeout exceeded when trying to connect` escaping `run()`. Green `63e853a`: `23 passed (23)`, typecheck passed. No refactor.

### Gates after the third review

On `02c21f3`: `format:check`, `verify` (`209 passed`), `test:coverage` (94.88 / 92.99 / 94.84 / 96.28), `build`, `test:integration` (`69 passed`) and `test:container` (12 migrations, smoke test passed) all exited 0.

### Addendum: three points from an independent review of `f590d80`

- Trigger while a page is being written. Red `40b3264`: the service integration file with `-t "second trigger"` reported `1 failed | 15 skipped (16)` with PostgreSQL `55P03`. Green `9dc9501`: the whole file `16 passed (16)`. No refactor.
- Cooldown cap. Red `90af608`: `-t "caps an advertised cooldown"` reported `1 failed | 23 skipped (24)`. Green `5ca2df9`: the whole file `24 passed (24)`. No refactor.
- ERP address with a path. Red `8b13f65`: `env.test.ts` reported `2 failed | 36 passed (38)`. Green `04716f9`: `38 passed (38)`; the sync command integration test `6 passed (6)`. No refactor.

On `04716f9`: `format:check`, `verify` (`212 passed`), `test:coverage` (94.9 / 92.99 / 94.89 / 96.3), `build`, `test:integration` (`70 passed`) and `test:container` (12 migrations, smoke test passed) all exited 0.

## Follow-up after the merge (2026-11-26)

Run with Node 24.12.0 from `b7a0f12`. Baseline: 213 unit and 78 integration tests. Specification first (`54cfc27`).

- Exact round results (`642e84a`): the two incomplete scan tests assert `interrupted`; the unit file reported `24 passed` and the integration file `16 passed`. Test only, so no Red.
- Request cut after saved pages. Red `df86250`: `erp-sync.service.test.ts` reported `1 failed | 24 passed (25)`, receiving `failed` with `timeout`.
- Integers outside the PostgreSQL range. Red `d6a3954`: the same file reported `3 failed | 24 passed (27)`, the two new cases receiving `completed` and the test of the previous item still failing.
- Early abort timer. The first Green draft also required `now() >= deadlineMs`. A script comparing `setTimeout` with `Date.now()` on Linux (`node:22-alpine`, v22.23.5) saw the timer fire early 0, 2 and 13 times in three runs of 600, and 0 in 600 on Windows. Red `facccb0`, run with that draft in the working tree: `3 failed | 25 passed (28)`, the new test receiving `failed` with `timeout`.
- Green `32940fb` (without the clock comparison): `2 failed | 26 passed (28)`, the remaining failures being the integer cases; "ERP request stalls" passed and typecheck passed.
- Green `faacbb8`: `erp-sync.service.test.ts` and `erp-client.test.ts` reported `80 passed (80)`, and typecheck passed.

No refactor.

On `faacbb8`: `format:check`, `verify` (`217 passed`), `test:coverage` (94.97 / 93.12 / 94.89 / 96.35), `build`, `test:integration` (`78 passed`) and `test:container` (13 migrations, smoke test passed) all exited 0.

## Review fixes for the follow-up (2026-11-27)

Fixes for the review of `4365cae` on pull request #7. Antonio asked for this
correction through a subagent, so the phases ran without the pause and
confirmation that `AGENTS.md` asks for between them. Run with Node 24.12.0 on
Windows (12 cores). No live ERP calls were made.

Findings confirmed against the files of `4365cae`:

- Round-wide progress: products and receivables stalling on their first request
  ended `interrupted` (the Red below).
- Untested condition: with `if (cutByDeadline)`, and separately with a count per
  resource, `pnpm test` reported `217 passed (217)`.
- Real-time test: without the fix, 400 repetitions failed 400 times on an idle
  machine, but with 36 busy processes 101 failed and 299 passed.

Phases:

- Specification first (`41c0017`).
- Fake timers (`d11f9b3`), real ERP client kept. Test only, so no Red: the unit
  file reported `28 passed (28)`. Without the deadline branch it reported
  `2 failed | 26 passed (28)`. Repeated 200 times, the rewritten test passed 200
  times with the fix and failed 200 times without it.
- Stalled first request. Red `55f85e6`: `erp-sync.service.test.ts` reported
  `2 failed | 29 passed (31)`; the products and receivables cases received
  `interrupted`. The case with nothing saved already passed and is covered by
  mutation M1 below.
- Green `08e90dc`: the saved page is tracked in a local variable of the resource
  copy and the `Progress` interface is gone. `31 passed (31)`, typecheck and lint
  passed. No separate refactor.
- Fake timers under load, on `08e90dc` with 36 busy processes: 400 repetitions
  passed 400 times with the fix and failed 400 times without it.

Mutation checks on `08e90dc` (unit file, 31 tests), each applied alone:

| Mutation                                 | Result                 | Failing tests                           |
| ---------------------------------------- | ---------------------- | --------------------------------------- |
| M1: `if (cutByDeadline)`                 | 3 failed and 28 passed | the three stalled first request cases   |
| M2: saved page shared by the whole round | 2 failed and 29 passed | the products and receivables cases      |
| M3: `now() >= deadlineMs` also required  | 1 failed and 30 passed | the early abort timer test              |
| M4: deadline branch removed              | 2 failed and 29 passed | the two tests that expect `interrupted` |

Integer limits and rejected values (`8c14244`). These test existing behavior, so
there is no Red; `erp-client.test.ts` and `erp-sync.service.test.ts` reported
`101 passed (101)`. Each mutation below was applied alone and then reverted:

| Mutation                                          | Failing tests                                                              |
| ------------------------------------------------- | -------------------------------------------------------------------------- |
| each of the nine fields back to `z.int()`         | that field's rejection, plus the service case for the two fields it covers |
| limits `-1000000000` and `1000000000`             | 9: every acceptance case                                                   |
| limits one short on both ends                     | 9: every acceptance case                                                   |
| limits one wide on both ends                      | 11: every rejection case and both service cases                            |
| invalid payload message quoting the body          | 17, including every rejection case and both service cases                  |
| an empty page and checkpoint saved before failing | 5: both service cases and the three stalled first request cases            |

On `8c14244`: `format:check`, `verify` (`238 passed`), `test:coverage` (94.98 /
93.12 / 94.89 / 96.36), `build`, `test:integration` (`78 passed`) and
`test:container` (13 migrations, smoke test passed) all exited 0.
