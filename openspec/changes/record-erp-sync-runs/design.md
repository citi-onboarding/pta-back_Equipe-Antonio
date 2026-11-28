## Context

The S1-05 service (`src/modules/erp-sync/erp-sync.service.ts`) runs one bounded round under a database lease. The steps are:

1. It checks the rate-limit cooldown.
2. It acquires `erp_sync_lease` and re-checks the cooldown.
3. It copies customers (full scan), products and receivables page by page. Each page and its checkpoint are written in one transaction that asserts the lease.
4. It records the result in the single-row `erp_sync_status`.

Retries happen in two layers.

- **The shared client** (`src/shared/erp/erp-client.ts:190-201`, `:262-271`) waits and repeats a request **once** in two cases:
  - a 429 whose Retry-After is under 5 minutes and fits in the time left;
  - a 503, after its Retry-After or 1 s when there is none.

  When the repeat succeeds, the service never sees an error. The S1-05 design records this split: "the shared client retries at most once".

- **The service's `listWithRetry`** then waits on a surfaced 429 that carries a Retry-After fitting in the time left. It retries 502/503/504 and network failures up to two more times. A 500 surfaces as `ErpUnexpectedStatusError` and is recorded as `unexpected`. On a lost lease, the round only logs. The scheduler route, the administrator route and `pnpm sync:erp` all go through `createErpSyncRound`.

The decisions behind this design (D1–D6) are in `tasks/S1-13/S1-13-task.md` outside the repository, and are summarized in proposal.md.

## Goals / Non-Goals

**Goals:**

- Write the run record through the round's existing transactions. This adds as few writes as possible and keeps the round within its 270 s budget.
- Keep the record and `erp_sync_status` consistent without changing what `erp_sync_status`, `/status` or `/run` report.

**Non-Goals:**

- No change to retry, paging, checkpoint, cooldown or lease semantics.
- No new dependency and no change to the existing log events.
- The only change to `src/shared` is the optional retry observer in Decision 4. It does not change when or how the client retries.

## Decisions

### 1. A new `sync_runs` table with its own enums

The `SyncRun` model maps to `sync_runs` with these columns:

- `id` (autoincrement integer);
- `kind` (`SyncRunKind`: `erp_sync`, `history_load`);
- `started_at` and `ended_at` (`timestamptz(3)`, the second nullable);
- `result` (`SyncRunResult`: `running`, `completed`, `interrupted`, `failed`);
- `failure_kind` (text, nullable) and `failure_http_status` (integer, nullable);
- the counts `customers_saved`, `products_saved`, `receivables_saved`, `rate_limit_waits` and `outage_retries`. These are integers, default 0, with a `CHECK (… >= 0)` constraint.

An index on `(started_at DESC, id DESC)` serves the listing.

- _Rejected:_ adding `running` to the existing `SyncOutcome` enum. `erp_sync_status.last_outcome` and the `/status` response share that enum, and a `running` value would leak into a contract that must not change.
- _Rejected:_ storing a free-text error summary. A text column invites exception messages, which can quote the ERP body or record data. The fixed `failure_kind` code plus the HTTP status answers "why did it not update" without that risk.
- `history_load` is created now so the S2 load needs no enum migration. Only the query that closes abandoned records filters on `kind = 'erp_sync'`, so a running S2 load is never closed by a sync round. The listing returns records of every kind.

### 2. Opening the record: inside the lease, before the first ERP request

After the locked cooldown re-check, one bounded transaction does three things. It is bounded by `Math.max(round deadline, now + cleanup grace)`, like the outcome write. A round whose budget is already spent still opens its record and then ends `interrupted`, as the S1-05 scenario "Round runs out of time" requires, instead of failing on the database deadline. The three steps are:

1. it asserts the lease;
2. it closes every `erp_sync` record still `running` as `interrupted`/`abandoned`, with `ended_at` set to now;
3. it inserts the new `running` record and returns its id.

The lease guarantees that no live round owns those open records. If this transaction fails, the round does not call the ERP. A `LeaseLostError` follows the existing lease-lost path. Any other error follows `recordFailure`, so `erp_sync_status` records `failed`/`unexpected`.

- _Rejected:_ opening the record before the lease. Triggers that report `already_running` would then create records, which contradicts D1.
- _Rejected:_ closing abandoned records on read. The listing must stay read-only.

### 3. Counting saved records in the page transaction

The page writers (`saveCustomers`, `saveProducts`, `saveReceivables`) take an optional run id. When it is present, the page transaction adds the page's record count to the matching column. A page that fails is rolled back with its count. A page discarded on a scan restart is saved with zero records. Without a run id, existing callers and tests behave as before.

- _Rejected:_ keeping counts in memory and writing them at the end. A crashed round would then show zero saved records although pages were saved.

### 4. Retry counters in memory, written when the record closes

Waits happen in both retry layers (see Context), so both report them to per-round counters.

- **Client:** the list query accepted by `createErpClient` (`ListQuery`) gets an optional `onRetry(kind)` callback. Its `kind` is `"rate_limited"` for a 429 and `"unavailable"` for a 503. The client calls it just before its single wait. Without the callback, the client behaves as before.
- **Service:** `listWithRetry` passes a callback that increments the round's counters. It also increments `rateLimitWaits` before each of its own 429 waits, and `outageRetries` before each of its own waits for an outage or network failure.

The counters live in memory for the round and are written when the record closes. A crashed round's record therefore shows zero waits, which is acceptable because it ends `abandoned` anyway.

- _Rejected:_ a wrapper around `fetch` or `wait` in `createErpSyncRound`. It cannot tell a 429 wait from a 503 wait without parsing responses a second time.
- _Rejected:_ counting only in `listWithRetry`. The card's example, one 429 followed by a successful repeat, would then record no wait.

### 5. Closing the record in the outcome transaction

`recordOutcome` takes an optional run with its id, counters and failure HTTP status. In the same transaction that upserts `erp_sync_status`, it updates the record `WHERE id = $id AND result = 'running'`. The record gets the outcome, `ended_at` equal to the outcome time, the failure kind, the HTTP status, `rate_limit_waits` and `outage_retries`. The close does not write the per-resource counts: the page transactions already wrote them (Decision 3).

- The status and the record commit together. If the commit fails, the existing fallback to `recordFailure` closes both as `failed`.
- If that also fails, the record stays `running` and the next round closes it as abandoned.
- A round that loses the lease writes nothing, as today. Its record is closed as abandoned by the round that took over.

The HTTP status comes from `ErpRequestError.status` or `ErpUnexpectedStatusError.status`. It is null for network, pagination, database and deadline errors.

### 6. Read route on the session-protected router

`GET /runs` is added to `createErpSyncStatusRouter`, which is mounted after the global `authenticate`. It is guarded by a new entry in `ErpSyncHttpDependencies`. That entry reuses the existing `const requireAdminRole = requireRole("ADMIN")` in `src/app/create-erp-sync-http.ts`. The run router is not used, because it accepts `X-Sync-Secret`.

- The query is validated with a Zod schema (`page`, `pageSize`, coerced integers with bounds). A failure maps to a 400 Problem Details body.
- The repository reads one page and the total in one transaction, ordered by `started_at DESC, id DESC`.
- The response is parsed by `syncRunListResponseSchema` and registered in `erp-sync.openapi.ts`, with only the session security scheme.

### 7. Existing test doubles

Opening the record is a new required operation of `ErpSyncStore`. The fake stores in `src/modules/erp-sync/erp-sync.service.test.ts` must provide it, or the S1-05 tests would fall into `recordFailure`. Those fakes gain the operation; the S1-05 assertions do not change.

## Risks / Trade-offs

- [A dead scheduler leaves a record `running` indefinitely] → The administrator sees the old start time with no end. The next round closes it, and the operations doc explains this.
- [Extra database work inside the round budget: one transaction at start, one update per page, a wider outcome transaction] → All of it runs in transactions bounded by the existing `bounded()` deadline. No extra round trip is added per page.
- [Unbounded table growth: about 24 rows a day] → Acceptable at this volume. Retention stays out of scope until someone asks for it.
- [The `erp-sync` capability is still introduced by the unarchived `erp-sync` change] → This change only adds requirements. Archive `erp-sync` before this change, so the delta lands on an existing spec.

## Migration Plan

- One additive migration (`prisma/migrations/<timestamp>_add_sync_runs/`) creates the two enums, the table, the checks and the index. No existing table changes, so the previous release keeps running on the migrated database.
- Deploy runs `prisma migrate deploy` as today. Records start with the first round after deploy, and earlier rounds are not backfilled.
- Rollback: redeploy the previous image. It ignores `sync_runs`. Dropping the table would need a new corrective migration, never an edit of this one.
