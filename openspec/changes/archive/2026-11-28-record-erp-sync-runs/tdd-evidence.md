# S1-13 TDD evidence

Gate 1 passed on 2026-11-28 (independent review, round 2; see `tasks/S1-13/portao-1-revisao.md` outside the repository). Each phase was explained in Portuguese and run only after the task owner confirmed it. Node 22.23.2.

## T21 — shared client reports its own retry (design decision 4)

Command: `pnpm exec vitest run src/shared/erp/erp-client.test.ts -t "reports its own retry"`

Red: two parameterized cases were added to `src/shared/erp/erp-client.test.ts`.

- A 429 with `Retry-After: 1` is followed by a valid page.
- A 503 without Retry-After is followed by a valid page.

In both cases the list query passes `onRetry`, and the injected `wait` records each event. The page assertion passed because the client already retries once. Both cases then failed on the event assertion and not on import or setup:

- `expected [ 'wait' ] to deeply equal [ 'onRetry:rate_limited', 'wait' ]`;
- `expected [ 'wait' ] to deeply equal [ 'onRetry:unavailable', 'wait' ]`.

Vitest reported `Tests  2 failed | 70 skipped (72)`. The client still ignores the callback. The case where no callback is passed is covered by the existing client tests, which passed before this change (`101 passed` together with the service tests).

Green: the list query in `src/shared/erp/erp-client.ts` gained the optional `onRetry` field. The client calls it just before its single wait, with `rate_limited` for a 429 and `unavailable` for a 503. When and how long the client waits are unchanged.

- The same focused command reported `Tests  2 passed | 70 skipped (72)`.
- The client and service files together (`vitest run src/shared/erp/erp-client.test.ts src/modules/erp-sync/erp-sync.service.test.ts`) reported `Tests  103 passed (103)`.
- `pnpm typecheck` and `eslint src/shared/erp` passed.

Refactor: the callback's argument is named `ErpRetryKind`, defined as an `Extract` of `ErpFailureKind`. This ties it to the existing failure vocabulary, and the service can reuse it. Prettier formatted the touched files. The same two files reported `Tests  103 passed (103)`, and the typecheck and lint stayed clean.

## Slice 2 — `sync_runs` migration and repository operations (T01, T09, T13, T18 and T19 at repository level, plus T10b ordering)

Command: `pnpm exec vitest run --config vitest.integration.config.ts src/modules/erp-sync/erp-sync.repository.integration.test.ts -t "synchronization run records"`. The tests run against PostgreSQL 17 in Testcontainers, with every migration applied.

**Red.** The operations did not exist yet, so a minimal stub was added first. `openRun` resolved to `0`, `listRuns` resolved to an empty page, and the new `runId` and `run` parameters were ignored. The stub had no table and no logic, so every failure is an assertion failure and none comes from an import. Nine tests in the new `synchronization run records` block cover:

- the table exists;
- an opened record is `running`, with no end and zero counts;
- per-resource counts are written in the page transaction, and a failed page rolls its count back;
- the close is written with the status, and keeps the per-resource counts;
- a failing close (negative count) leaves both the record and the status unwritten;
- a new round closes an earlier sync record as `interrupted`/`abandoned` at its own clock time, and a later close of that record does not reopen it;
- a running `history_load` record is not closed and is listed;
- negative counts are rejected;
- records are ordered newest first and then by id, with paging and a page beyond the end.

Vitest reported `Tests  9 failed | 16 skipped (25)`. The assertion failures included:

- `expected false to be true`, for the table checks;
- `expected { items: [], total: +0 } to deeply equal { items: [ { id: +0, …(11) } ], …(1) }`;
- `expected [] to match object [ { id: +0, customersSaved: 2, …(2) } ]`;
- `promise resolved "undefined" instead of rejecting`.

**Green.** This phase added:

- the `SyncRunKind` and `SyncRunResult` enums and the `SyncRun` model in `prisma/schema.prisma`;
- the additive migration `prisma/migrations/20261128000000_add_sync_runs/`, with its table, the `(started_at DESC, id DESC)` index and the non-negative check;
- `openRun`, which asserts the lease, closes the open `erp_sync` records and inserts the new record;
- the per-resource increment inside `savePage`;
- the conditional close inside the `recordOutcome` transaction;
- `listRuns`, which reads one page and the count in one `RepeatableRead` transaction.

`pnpm db:generate` regenerated the client. The whole file then reported `Tests  25 passed (25)`: the 16 S1-05 tests and the 9 new ones.

**Refactor.** The stub comments are gone. The column for each resource comes from a typed `savedColumn` map, and `StoredSyncRun` uses the generated enums.

Drift check: a disposable `postgres:17-alpine` received `prisma migrate deploy` ("All migrations have been successfully applied."). Then `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma` reported "No difference detected."

After Prettier, these checks passed:

- `eslint src/modules/erp-sync`;
- `pnpm typecheck`;
- `vitest run src/modules/erp-sync src/shared/erp`: `Tests  144 passed (144)`;
- the repository integration file: `Tests  25 passed (25)`.

## Slice 3 — run record lifecycle in the service (T02 to T06b, T09, T14, T16, T17, T18 and lease loss, at service level)

Command: `pnpm exec vitest run src/modules/erp-sync/erp-sync.service.test.ts`. The tests use fake ERP listings, a fake store and an injected clock and `wait`.

**Red.** The existing fakes (`store()` and the cast store of the first test) gained an `openRun` that resolves to `1`, and their S1-05 assertions did not change (design §7). The new `synchronization run record` block has 16 tests. They check that:

- the record opens after the lease and the locked cooldown check, before the first ERP request;
- a completed round closes the record with its counts, and its page saves carry the run id;
- a round that runs out of time closes the record as interrupted;
- the client and service waits are both counted, giving 2 rate-limit waits, or 3 outage retries for a client 503, a service 503 and a network error;
- a failed round closes the record with a fixed code and HTTP status, for a 429 longer than the round, a persistent 503, a 500 and a failing page save;
- a page discarded on a scan restart is passed with zero records;
- a round that cannot open its record makes no ERP request and fails, and the outcome carries no run;
- a lost lease leaves the record open;
- a round whose outcome cannot be recorded attempts to close the record with both outcomes;
- no record opens during a cooldown before or after the lease, or when the lease is held.

Vitest reported `Tests  13 failed | 34 passed (47)`, and all 13 failures were assertions. Examples:

- `expected [ 'status', 'lease', 'status', …(1) ] to deeply equal [ 'status', 'lease', 'status', …(2) ]`;
- `expected undefined to deeply equal { id: 41, rateLimitWaits: +0, …(2) }`;
- `expected { status: 'completed' } to deeply equal { Object (status, kind) }`.

The three "opens no record" cases passed already. They state an absence that the service without records trivially satisfies, so they are kept as guards for D1, not as Red evidence.

**Green.** The service changes are:

- `ErpSyncStore` now includes `openRun`;
- the round opens its record inside `runWithLease`, before `copyAll`;
- `listWithRetry` passes `onRetry` to the client and counts its own waits;
- the page saves receive the run id;
- `recordOutcome` and `recordFailure` pass the close, which carries the counters and, on failure, the ERP HTTP status.

The unit file reported `Tests  47 passed (47)`.

Running the integration suites (`vitest run --config vitest.integration.config.ts src/modules/erp-sync src/app`) then exposed two S1-05 regressions: "stops before requesting a page when the round budget is exhausted" and "keeps the last success when a later round runs out of time". Both failed with `expected { Object (status, kind) } to deeply equal { status: 'interrupted' }`. Opening the record was bounded by the already-spent round deadline, so it failed with `SyncDeadlineError`. Following SDD, design §2 was updated first: the record opens bounded by `Math.max(deadline, now + cleanup grace)`, like the outcome write. The code then followed, and the suites reported `Tests  160 passed (160)` (unit) and `Tests  60 passed (60)` (integration, 5 files).

**Refactor.** Prettier, plus spacing after the new helpers (`RetryCounts`, `countRetry`, `erpStatus` and `runClose`). The unit suites reported `Tests  160 passed (160)` and the integration suites `Tests  60 passed (60)`. `eslint src/modules/erp-sync src/shared/erp` and `pnpm typecheck` passed.

## Slice 4 — rounds against PostgreSQL with the real ERP client (T05, T05a, T06, T06a, T07 record side, T08, T19, T20)

Command: `pnpm exec vitest run --config vitest.integration.config.ts src/modules/erp-sync/erp-sync.service.integration.test.ts`. The round uses the real `createErpClient` and a fake ERP transport, and the client and the service share an injected clock and `wait`.

Tests added to the `synchronization run records with the real ERP client` block:

- a 429 with `Retry-After: 1` followed by a page gives `completed`, `rateLimitWaits = 1`, one customer saved, and an end one second after the start;
- a 503 followed by a page gives `completed` with `outageRetries = 1`;
- a persistent 503 after page 1 gives `failed`, `unavailable`/503 and `customersSaved = 1`, the saved customer stays, and `outageRetries = 5` (three service attempts, each with the client's own retry, plus two service waits);
- a 429 of 10 hours after page 1 gives `failed`, `rate_limited`/429, `customersSaved = 1`, and the cooldown is kept in the status;
- two rounds in sequence give two records, and the first is unchanged;
- a record left open by a crashed round is closed as `interrupted`/`abandoned` at the next round's start time;
- an ERP 401 whose body and headers carry a sentinel key, token and customer name gives a record with only `rejected_credentials`/401, and none of the sentinels appears in `SELECT * FROM sync_runs`.

The command suite gained "keeps a run record for a round started from the command line": `pnpm sync:erp` adds one `erp_sync` `completed` record with one customer, one product and one receivable.

**These are not Red evidence.** Slices 2 and 3 had already implemented the behavior, so the new tests passed on their first run: `Tests  23 passed (23)` for the service file and `Tests  7 passed (7)` for the command file. To show that the required Red-note scenarios cannot pass without the behavior, two temporary mutations were applied and then reverted with `git checkout`:

- the client's `onRetry` call was replaced by a no-op;
- the abandoned-record update matched no row (`id: -1`).

Under the mutations, `-t "real ERP client"` reported `Tests  4 failed | 3 passed | 16 skipped (23)`, all on assertions: the rate-limit wait, the outage-cleared retry, the persistent-outage count and the abandoned record. The two files were then confirmed identical to the commit.

T07 stays weak by construction, as noted at gate 1. The record has no free-text column, and the client's error messages are fixed, so there is no realistic path for a sentinel to reach it. The test guards against a future text column.

After Prettier, these checks passed:

- `eslint src/modules/erp-sync src/app`;
- `pnpm typecheck`;
- the integration suites (`src/modules/erp-sync src/app`): `Tests  68 passed (68)`.

## Slice 5 — `GET /api/v1/erp-sync/runs` (T10, T10b, T10c, T11, T11b, T12, T13 HTTP side, T15, T15a, T07 HTTP side)

Commands:

- `pnpm exec vitest run --config vitest.integration.config.ts src/app/erp-sync-access.integration.test.ts`: real S1-01 sessions, PostgreSQL and `createApp`;
- `pnpm exec vitest run src/app/create-app.test.ts -t "run history route"`: the published contract.

**Red.** The integration `run history route` block covers:

- ADMIN reads three records newest first, with defaults, `recordsSaved` totals and exactly the contract fields;
- paging returns page 2 of 2, and a page past the end is empty with `total 5`;
- a running sync record and a running history load are listed;
- an empty history returns `items: []` and `total 0`;
- `page=0`, `pageSize=0`, `pageSize=101`, `page=1.5` and `page=abc` get 400;
- SELLER, MANAGER and FINANCE get 403;
- no session, an invalid token, an expired session and the scheduler secret alone each get 401.

Every refusal runs on an app whose `readRuns` is a spy, and the tests assert that the spy was not called.

Separately, `create-app.test.ts` covers the contract of `/runs`: `bearerAuth`-only security, the `page` and `pageSize` query parameters, the 200/400/401/403 responses and the `ErpSyncRun.kind` enum.

The Red results were:

- the integration file reported `Tests  12 failed | 9 passed (21)`, with failures such as `expected 200 "OK", got 404 "Not Found"`, `expected 400 "Bad Request", got 404` and `expected 403 "Forbidden", got 404`;
- the contract test reported `expected undefined to deeply equal [ { bearerAuth: [] } ]`.

The four 401 cases passed from the start, because the global session middleware already rejects them. They are kept as guards for the "no access without a session" rule.

The full-record test's exact `toEqual` is also the HTTP side of T07: the response holds only fixed codes, numbers and times.

**Green.** This phase added:

- `syncRunsQuerySchema`, with coerced integers, defaults 1 and 20, and a maximum of 100;
- `syncRunSchema` (`ErpSyncRun`) and `syncRunListResponseSchema` (`ErpSyncRunList`);
- the route `GET /runs` on the session-protected router, guarded by the new `requireAdminRole` dependency, which reuses the existing `requireRole("ADMIN")`;
- the `readRuns` dependency, composed in `src/app/create-erp-sync-http.ts`;
- the registration in `erp-sync.openapi.ts`;
- a regenerated `openapi.json` (`pnpm openapi:generate`).

The `/runs` query is parsed with Zod, and a `ZodError` becomes the existing 400 validation problem.

The Green results were `Tests  21 passed (21)` (integration), `Tests  34 passed (34)` (`create-app.test.ts`), and `pnpm openapi:check` passed.

**Refactor.** Prettier formatted the touched files. The checks were:

- `eslint src`;
- `pnpm typecheck`;
- `pnpm test`: `Test Files  19 passed (19)`, `Tests  257 passed (257)`;
- integration of `src/modules/erp-sync src/app`: `Tests  84 passed (84)`;
- `pnpm openapi:check` passed.

## Consolidation — gates on 2026-11-28 (Node 22.23.2, after `e2cbfe0`)

| Command                 | Result                                                                                                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`     | "All matched files use Prettier code style!"                                                                                                                                |
| `pnpm verify`           | exit 0. Unit `Tests  257 passed (257)`, architecture `Tests  3 passed (3)`, `spec:validate` "Totals: 6 passed, 0 failed (6 items)", plus `openapi:check` and `skills:check` |
| `pnpm test:coverage`    | exit 0. `Tests  257 passed (257)`, All files 95.21 % statements                                                                                                             |
| `pnpm build`            | exit 0                                                                                                                                                                      |
| `pnpm test:integration` | exit 0. `Test Files  7 passed (7)`, `Tests  111 passed (111)`                                                                                                               |
| `pnpm test:container`   | First run: exit 13. The migrations applied, and then the readiness `fetch` never settled. Immediate rerun: "Production container smoke test passed."                        |

## Gate 2 fix — interrupted record (scenario "Round runs out of time", T04)

The gate 2 review (round 1) found the unit test "closes the record of a round that runs out of time" too weak. Its `toMatchObject` would accept an extra failure code, and its page-save override dropped the run id.

The test now records each customer page save (`count`, `runId`) and asserts the close with `toEqual`: `{ outcome: "interrupted", at: <cut time> }` with the exact run and no failure code or HTTP status. It also asserts that the page saved before the cut was passed with `runId: 41`.

- Correct code: `Tests  1 passed | 46 skipped (47)`.
- Mutation 1 (an interrupted close gets `failureKind: "deadline"`): `expected [ { outcome: { …(3) }, …(1) } ] to deeply equal [ { outcome: { …(2) }, …(1) } ]`.
- Mutation 2 (`saveCustomers` without the run id): `expected [ { count: 1, runId: undefined } ] to deeply equal [ { count: 1, runId: 41 } ]`.

Both mutations were reverted with `git checkout`, and the file was confirmed identical to the commit.
