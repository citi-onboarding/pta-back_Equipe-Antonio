---
change_id: harden-back-tests
date: 2026-12-05
status: done
owners: [Kaio]
tags: [tests, delivery, database, erp-sync]
related_adrs: []
openspec_change: openspec/changes/archive/2026-12-06-harden-back-tests/
---

# S2-23 Firmer back-end tests

## Objective

Close four gaps without changing runtime behaviour:

- two behaviours of the container health request had no test;
- one container health test had too tight a deadline;
- one database test failed at random under load;
- `saveCustomers` could be called without the synchronization lease.

## Change made

- **Container health request** (`scripts/container-health.mjs`, unchanged): two new tests in `tests/delivery/container-health.test.ts`.
  - **Timer cleared.** It runs in a child process with a fake `fetch` and a 60-second deadline. The request settles once with a response and once with another error. The child must exit on its own: a deadline timer left armed would hold it until the 10-second spawn timeout.
  - **Other errors unchanged.** A stubbed global `fetch` rejects with a specific error object, and the request must reject with that same object.
- **Deadline raised.** "Resolves with the response when the API answers" now uses a 1-second request deadline instead of 200 ms.
- **Database connection test** (`src/shared/database/create-database.test.ts`).
  - The 750 ms window now starts when the test server receives the connection, and a 5-second ceiling covers a connection that never arrives.
  - Cleanup closes a connection that arrives after it has started.
  - The cause is in Implementation notes.
- **`saveCustomers` signature** (`src/modules/erp-sync/erp-sync.repository.ts`): `checkpoint: PageCheckpoint | undefined, lease: Lease`.
  - A type-only test, `erp-sync.repository.test.ts`, proves through `pnpm typecheck` that the parameter is `Lease` and that a call without it does not compile.
  - The integration tests that saved customers without a lease now hold one. They use a file-level `holdLease` helper, and an `afterEach` frees the lease.
  - The test "records no change when the page that carries it fails" now expects the out-of-range error, so a lease failure cannot pass for it.

## Resulting behavior

- **Container health request:**
  - removing the timer cleanup, or doing it only on success, fails the new timer test;
  - wrapping or replacing a non-deadline error fails the new error test.
- **Database test:** it no longer depends on how long Prisma takes to prepare its first query. Removing the connection limit still fails it, with `expected 'late' to be 'rejected'`.
- **`saveCustomers`:** a call without a lease is a compile error. At run time, production passes the same arguments as before, so synchronization behaves the same.

## Impact

- No API, OpenAPI, database, configuration or runtime change.
- The repository's other writers, `saveProducts` and `saveReceivables`, still take an optional lease. The task owner kept this change to `saveCustomers`.

## Validations executed

Node v22.23.2. The outputs were observed on 2026-12-05; logs are kept with the task evidence outside the repository.

- `pnpm exec openspec validate harden-back-tests --strict --no-interactive` → `Change 'harden-back-tests' is valid`.
- **Mutation runs on `scripts/container-health.mjs`**, each reverted. Baseline `Tests 6 passed (6)`.
  - No `clearTimeout`: `2 failed | 4 passed`, `expected 'SIGTERM' to be null`.
  - `clearTimeout` only on success: `1 failed | 5 passed`.
  - Wrapped error: `2 failed | 4 passed`.
  - Always the deadline message: `2 failed | 4 passed`.
- **Database test under CPU load:** 32 CPU-bound processes on 16 cores, kept alive through every run, alternating the old and the new test 12 times each.
  - The old test failed 12 of 12: 10 times with `Test timed out in 10000ms.` and twice with `expected 'late' to be 'rejected'`.
  - The new test passed 12 of 12.
  - Without `connectionTimeoutMillis`, the new test fails with `expected 'late' to be 'rejected'` in 865 ms.
- **Type test:** against the optional lease, `pnpm typecheck` failed with `TS2344` (expected `Lease`, actual includes `undefined`) and `TS2578` (unused `@ts-expect-error`). It passes with the required lease.
- `pnpm test:integration` → `Test Files 32 passed (32)`, `Tests 639 passed (639)`.
- `pnpm test:coverage`, 20 runs in a row at `9bef827` → 20 of 20 exit 0, each `Tests 1402 passed (1402)`, all files 94.58 % statements, 92.04 % branches, 93.43 % functions, 95.65 % lines.
- `pnpm format:check` → `All matched files use Prettier code style!`
- `pnpm verify` → exit 0: `Tests 1402 passed (1402)`, architecture `Tests 3 passed (3)`, `spec:validate` `Totals: 19 passed, 0 failed (19 items)`; typecheck, lint, `openapi:check` and `skills:check` passed.
- `pnpm build` → exit 0.
- `pnpm test:container` → exit 0, `All migrations have been successfully applied.` and `Production container smoke test passed.`

## Related artifacts

- Proposal: `openspec/changes/archive/2026-12-06-harden-back-tests/proposal.md`
- Design: `openspec/changes/archive/2026-12-06-harden-back-tests/design.md`
- Tasks: `openspec/changes/archive/2026-12-06-harden-back-tests/tasks.md`
- Archived by the session that reviewed the release from `develop` to `main`, on a decision Antonio delegated to it on 2026-12-06 ("decide, see if it makes sense").
- Specifications: Not applicable. The change sets `skip_specs: true` because no spec-level behaviour changes.
- Earlier change whose follow-up this closes: `docs/changes/bound-container-smoke-requests.md`
- ADR: Not applicable. Test hardening and a stricter internal parameter type are local and reversible.

## Usage

Not applicable. The tests run in `pnpm test` and `pnpm test:integration`, as before.

## Implementation notes

- **Why the database test failed.** Before its first connection, Prisma 7 decodes and compiles its query compiler WebAssembly module (`src/shared/database/generated/internal/class.ts`).
  - That compilation is synchronous: it took 38–59 ms idle and 585–639 ms under CPU load.
  - The configured 250 ms limit only starts when `pg` opens the connection, but the old window started at `$queryRaw`.
  - Under load, the window's timer fired first, between 1.5 and 2.3 s, after the blocked event loop. The test then saw `late`.
  - When cleanup ran before the late connection arrived, that socket kept the test server open, and the test hung until the Vitest timeout.
  - The code under test rejected the query in every measured run.
- **Remaining assumption.** The window measured from the connection leaves about 314 ms over the worst interval measured between connection and rejection (436 ms).
