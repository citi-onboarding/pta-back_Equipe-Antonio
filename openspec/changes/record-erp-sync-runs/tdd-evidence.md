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
