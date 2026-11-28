## 1. SDD

- [x] 1.1 Record decisions D1–D7 (Kaio, 2026-11-28) and the card's example ("completed with a wait, 118 customers read") in the task file and the proposal.
- [x] 1.2 Write the delta spec for run records and the administrator run history, with failure and authorization scenarios.
- [ ] 1.3 Pass gate 1 (independent review of the task, prompt and this change) before any test or production code.

## 2. Red: the developer writes failing tests, one slice at a time

Each slice explains in Portuguese and waits for confirmation before Red, Green and Refactor. A Red run must fail on an assertion, not on an import or the environment.

- [x] 2.1 Migration and persistence (PostgreSQL integration). The migration creates `sync_runs`, and the defaults, non-negative checks and both kinds are accepted. Opening a record closes earlier `running` `erp_sync` records as `abandoned` and leaves `history_load` ones alone. Closing only touches a `running` record, and page counts roll back with a failed page.
- [x] 2.2 Service lifecycle (unit tests with a fake ERP and store). These tests cover:
  - the record opens before the first ERP request;
  - completed, interrupted and failed outcomes, with exact per-resource counts;
  - a 429 wait counted on a completed round;
  - outage retries counted;
  - persistent 429 and persistent 503 failures, with the code and HTTP status;
  - a 500 recorded as `unexpected`/500;
  - a discarded restart page not counted;
  - no record when the round is cooling down (before or after the lease) or already running;
  - no ERP request when the record cannot be opened;
  - a lost lease leaves the record open.
- [x] 2.2a Shared client (unit tests in `src/shared/erp/erp-client.test.ts`). With the callback, the client calls `onRetry("rate_limited")` before its single 429 wait and `onRetry("unavailable")` before its single 503 wait. Without the callback, behavior is unchanged.
- [x] 2.3 Sanitization. A failing ERP response carrying a sentinel key, token and customer data leaves none of them in the stored record or in the HTTP response.
- [x] 2.4 Round integration (PostgreSQL with the real `createErpClient`, a fake ERP over HTTP and an injected `wait`). This covers:
  - rounds in sequence;
  - a failure after saved pages keeping the data and the counts;
  - the outcome and record staying consistent;
  - an abandoned record closed by the next round;
  - a 429 with `Retry-After: 1` then 200, giving `completed` with one rate-limit wait;
  - a 503 without Retry-After then 200, giving `completed` with one outage retry.
- [x] 2.5 HTTP route (Supertest with the real S1-01 guard). This covers:
  - ADMIN: 200, ordering, defaults, paging past the end, an empty list and a running record;
  - invalid `page`/`pageSize`: 400;
  - SELLER, MANAGER and FINANCE: 403;
  - anonymous, invalid and expired sessions: 401;
  - the scheduler secret alone: 401;
  - no record read on any refusal.
- [x] 2.6 Contract and command. The generated OpenAPI lists `/api/v1/erp-sync/runs` with only the session scheme. `pnpm sync:erp` leaves a record.

## 3. Green

- [x] 3.1 Add the `SyncRun` model, its enums and the additive migration. Regenerate the Prisma client.
- [x] 3.2 Add the repository operations: open with abandoned closing, page counts in the page transactions, closing inside `recordOutcome`, and the paginated listing.
- [x] 3.2a Add the optional `onRetry` callback to the client's list query.
- [x] 3.3 Wire the service (passing `onRetry`, and adding the open operation to the fake stores in `erp-sync.service.test.ts` without changing the S1-05 assertions): open after the locked cooldown check, count waits and retries in `listWithRetry`, and pass the run to page saves and outcomes.
- [x] 3.4 Add the query and response Zod schemas, the `GET /runs` route with the `requireAdminRole` dependency, the app composition and the OpenAPI registration. Regenerate `openapi.json`.

## 4. Refactor

- [x] 4.1 After each Green slice, simplify with the same tests green and record the phase result in `tdd-evidence.md`.

## 5. Consolidation

- [x] 5.1 On Node 22, run and record the observed output of:
  - `pnpm format:check`;
  - `pnpm verify`, which includes the typecheck, lint, unit tests, architecture, `openspec validate --all --strict`, `openapi:check` and `skills:check`;
  - `pnpm test:coverage`;
  - `pnpm build`;
  - `pnpm test:integration`;
  - `pnpm test:container`.
- [x] 5.1a Confirm the typecheck (`pnpm typecheck`) and `pnpm exec openspec validate record-erp-sync-runs --strict --no-interactive` lines in that output.
- [x] 5.2 Update `docs/erp-sync-operations.md` (reading the history, the abandoned records and the fields). Write `docs/changes/record-erp-sync-runs.md` from the template, assess the ADR criteria, and describe rollout and rollback.
- [ ] 5.3 Pass gate 2 (independent diff review), then prepare the pull request for Kaio and Antônio when Kaio asks. Archive only with separate confirmation, after `erp-sync` is archived.
