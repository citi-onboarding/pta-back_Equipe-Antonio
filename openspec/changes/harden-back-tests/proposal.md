## Why

Three back-end safeguards are weaker than they look (task S2-23):

- **Two `fetchPath` behaviours are untested.** Mutation runs during the S1-13 review left two behaviours of `scripts/container-health.mjs` unguarded, and the three tests stayed green (`docs/changes/bound-container-smoke-requests.md`, "Not covered by a test"):
  - the deadline timer is cleared when the request settles;
  - errors other than the deadline are rethrown unchanged.
- **One unit test fails at random under `pnpm test:coverage`:** `src/shared/database/create-database.test.ts:37`, `expected 'late' to be 'rejected'`.
- **`saveCustomers` accepts a call without the synchronization lease**, the guard that keeps a round that lost its turn from writing (`erp-sync` requirement "One round at a time").

A gate that fails at random teaches the team to ignore red runs, and a guard that can be left out by accident is not a guard.

## What Changes

- Add a delivery test proving that `fetchPath` clears its deadline timer once the request settles, with a response or with another error. Without that, the referenced timer keeps the smoke test's Node process alive until the deadline.
- Add a delivery test proving that an error other than the deadline reaches the caller as the same error object, not as the deadline message.
- Raise the request deadline in the test "resolves with the response when the API answers" from 200 ms to 1 s. A local answer can take longer than 200 ms on a loaded machine.
- Fix the unstable database test. Its 750 ms window starts before Prisma prepares its first query, and that work depends on machine load, so the window now starts when the connection reaches the test server (cause in design.md).
- Make the `lease` parameter of `saveCustomers` required, so a call without it does not compile. Its `checkpoint` stays optional in value (`PageCheckpoint | undefined`). The integration tests that called it without a lease now hold one.
- No runtime behaviour changes: production already passes a checkpoint and a lease on every call.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. No spec-level behaviour changes: the tests and one parameter type get stricter, and the API, the synchronization and the container smoke test behave as before. The change sets `skip_specs: true`, as `bound-container-smoke-requests` did.

## Impact

- **Code:**
  - `src/modules/erp-sync/erp-sync.repository.ts`: the `saveCustomers` signature;
  - the tests listed in tasks.md.

  `scripts/container-health.mjs` is not expected to change: the new tests should pass against it, and they are proved by mutation.

- **API:** no change. `openapi.json` is unchanged.
- **Database:** no migration.
- **Security:** no change. Making the lease required removes a way to write synchronized data without the guard.
- **Observability:** no change.
- **Documentation:** `docs/changes/harden-back-tests.md`.

## Out of scope

- Changing the synchronization behaviour (task card).
- Making the lease required in `saveProducts` and `saveReceivables`. They have the same optional parameter, but the task owner kept this change to `saveCustomers` (2026-12-05). The pull request suggests them as a follow-up.
- The deadline of the other container-health test ("fails within its deadline…"), the smoke script `scripts/test-container.mjs`, and running the container test in CI.
