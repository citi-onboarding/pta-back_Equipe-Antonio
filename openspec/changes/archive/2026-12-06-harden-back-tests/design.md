## Context

See proposal.md, Why. Current state:

- `fetchPath` (`scripts/container-health.mjs`) arms a referenced `setTimeout` that aborts an `AbortController`. The `catch` turns an abort caused by that timer into `<path> did not respond within <n> ms.` and rethrows anything else; `finally` clears the timer. The three tests in `tests/delivery/container-health.test.ts` cover the deadline, a 200 response and the exit-13 guard.
- `create-database.test.ts` points `createDatabase(url, 250)` at a TCP server that accepts and never answers. It races the query against a 750 ms timer that starts when the test calls `$queryRaw`.
- `saveCustomers(customers, checkpoint?, lease?, deadlineMs?, runId?)` checks the lease inside the page transaction only when a lease is passed. The service always passes one (`erp-sync.service.ts`, `copyOne`), but about twenty integration test calls pass none.

## Cause of the unstable test

Measured on 2026-12-05. Logs are kept with the task evidence outside the repository.

- **Reproduced.** With 32 CPU-bound processes on a 16-core machine, the unchanged test failed in 5 of 15 runs with `expected 'late' to be 'rejected'`.
- **Where the time goes.** A probe split the race into three intervals: from `$queryRaw` to the server accepting the TCP connection, from accept to rejection, and the total. On the first client of a worker:

  | Load                               | From `$queryRaw` to accept | From accept to rejection |
  | ---------------------------------- | -------------------------- | ------------------------ |
  | idle                               | 88–119 ms                  | 250–263 ms               |
  | under the full `test:coverage` run | 192–284 ms                 | about 250–320 ms         |
  | under CPU load                     | up to 1144 ms              | 102–436 ms               |

  Later clients in the same worker reach the server in 7–36 ms.

- **What runs before the connection.** On its first query, Prisma 7 decodes and compiles its query compiler WebAssembly module (`src/shared/database/generated/internal/class.ts`, `getQueryCompilerWasmModule`). Measured alone, that step took 38–59 ms idle and 585–639 ms under CPU load.
- **Conclusion.** The configured 250 ms limit only starts when `pg` opens the connection. The test's 750 ms window also counts this one-time, load-dependent preparation. Under coverage instrumentation and parallel workers the preparation can pass 500 ms, and the window closes before the connection limit fires. The code under test behaves correctly in every run: the query is always rejected.
- **Second failure mode, same cause.** On the branch, under the same load kept alive through every run, the unchanged test failed 12 of 12: twice with `expected 'late' to be 'rejected'` and 10 times with `Test timed out in 10000ms.` Instrumented runs show the order: the window closes first (1574–2251 ms), then the cleanup destroys the sockets it knows, then the late connection arrives. That socket is never destroyed, so `server.close()` never completes and the test hangs until the Vitest timeout. The fix therefore also closes any connection that arrives once cleanup has started.

## Decisions

1. **The database test measures from the connection.**
   - The 750 ms window starts when the test server receives the connection. That is the moment the configured limit governs, so a correct client is rejected about 250 ms later, plus timer lateness under load (at most about 190 ms measured).
   - A separate, generous ceiling makes the test fail with a clear result if the connection never arrives, instead of waiting for the Vitest timeout.
   - The test keeps proving the guarded behaviour. Remove `connectionTimeoutMillis` and the query waits forever, so the window closes and the test fails; task 3.2 shows this.
   - _Rejected:_
     - a longer window from `$queryRaw` (such as 2 s) still depends on load and weakens what the test proves;
     - warming Prisma with a first query against a real database needs a PostgreSQL in a unit test;
     - retrying the test hides the cause.
2. **The `fetchPath` tests use a fake `fetch`, the external dependency, never a fake `fetchPath`.**
   - _Timer cleared._ Like the exit-13 test, it runs in a child process, where only the module's own handles can keep Node alive:
     - the fake `fetch` settles at once (once with a response, once with another error);
     - the deadline is long (60 s);
     - the child must exit by itself well before that deadline.

     If the timer is not cleared, the referenced timer holds the child until the spawn timeout, and the test fails.

   - _Other errors unchanged._ In process, a stubbed global `fetch` rejects with a specific error object before the deadline. The test expects the same object, with its own message, not the deadline message.
   - _Rejected:_ fake timers. They would also replace undici's internal timers and count timers that are not the module's.
3. **"Resolves with the response" gets a 1 s request deadline.** The test still asserts a 200 response. The Vitest timeout of 2 s stays, above the new deadline.
4. **`lease: Lease` is required in `saveCustomers`; `checkpoint` becomes `PageCheckpoint | undefined`.**
   - TypeScript does not allow a required parameter after an optional one. Typing the checkpoint as "value or `undefined`" keeps every current semantic: no checkpoint means no `sync_state` write.
   - A type-only unit test, proved by `pnpm typecheck` like `send-validated.test.ts`, asserts that the parameter is `Lease` and that a call without a lease is a compile error.
   - Integration tests that saved customers without a lease acquire one through the repository's `acquireLease`, using a `holdLease` helper in each test file, and clean it up. The service integration test releases its lease before starting a round.
   - _Rejected:_
     - making the checkpoint required too: production always passes one, but tests that save without a checkpoint would start writing `sync_state` rows, which changes what they test;
     - an options object: a wider signature change than the task needs.

## Risks / Trade-offs

- **[A lease held by one test leaks into the next]** → each test that holds a lease removes it in its cleanup. Tests that already clean `erp_sync_lease` keep doing so.
- **[Timer lateness under heavy load still exceeds the window from the connection]** → the window leaves about 314 ms over the worst interval measured from the connection to the rejection (436 ms), and 500 ms over the configured 250 ms limit. The task requires 20 consecutive green `pnpm test:coverage` runs, and the test also runs 15 times under the same CPU load that broke it.
- **[A child-process test is slower]** → one extra short child process, like the existing exit-13 test.

## Migration Plan

Not applicable: no runtime change, no migration and no configuration. Rollback is a revert.
