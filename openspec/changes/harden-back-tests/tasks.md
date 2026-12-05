## 1. SDD

- [x] 1.1 Bound the task S2-23 from the task card, `docs/changes/bound-container-smoke-requests.md` ("Not covered by a test") and the measured cause of the unstable test (design.md).
- [x] 1.2 Write the proposal and design, and declare `skip_specs: true` because no spec-level behaviour changes.
- [x] 1.3 Run `openspec validate harden-back-tests --strict` and pass Gate 1 (independent review of the plan). `Change 'harden-back-tests' is valid`; Gate 1 passed in its first round on 2026-12-05.

## 2. Red

- [x] 2.1 The developer writes the container-health test that the deadline timer is cleared when the request settles, with a response and with another error. Run it against the current module (expected to pass), then against a temporary mutation without `clearTimeout`, and record the failure. Current module: `Tests 6 passed (6)`. Without `clearTimeout`: `2 failed | 4 passed`, `expected 'SIGTERM' to be null`. With `clearTimeout` only on success: `1 failed | 5 passed`.
- [x] 2.2 The developer writes the container-health test that an error other than the deadline is rethrown as the same object. Run it against the current module, then against a temporary mutation that wraps or replaces the error, and record the failure. Wrapped error and deadline message: `2 failed | 4 passed` each, `expected Error: … to be TypeError: fetch failed`.
- [x] 2.3 Record the unstable test failing against the unchanged test under CPU load (`expected 'late' to be 'rejected'`, 5 of 15 runs on 2026-12-05). On the branch, under 32 CPU-bound processes kept alive through every run, the unchanged test failed 12 of 12: 10 times with `Test timed out in 10000ms.`, a second mode with the same cause recorded in design.md, and twice with `expected 'late' to be 'rejected'`.
- [x] 2.4 The developer writes the type assertion for `saveCustomers` (the lease parameter is `Lease`, and a call without a lease does not compile). Run `pnpm typecheck` and record the failure against the optional parameter. Exit 2: `TS2344` (`Lease` against an actual type that includes `undefined`) and `TS2578: Unused '@ts-expect-error' directive`.

## 3. Green

- [x] 3.1 Change the deadline of "resolves with the response when the API answers" from 200 ms to 1 s. `Tests 6 passed (6)`.
- [x] 3.2 Rewrite the database test so its window starts when the test server receives the connection, with a separate ceiling. Run it 15 times under the same CPU load (no failure), and against a temporary mutation without `connectionTimeoutMillis` (it fails). Alternating with the old test under the same live load, the new test passed 12 of 12 and the old one failed 12 of 12. A first series of 15 passed, but the load ended after run 11. Without `connectionTimeoutMillis`: `expected 'late' to be 'rejected'` in 865 ms.
- [x] 3.3 Make `lease` required and `checkpoint` `PageCheckpoint | undefined` in `saveCustomers`. Give the integration tests that save customers a lease, then run `pnpm typecheck` and `pnpm test:integration`. `pnpm typecheck` exit 0. `pnpm test:integration`: `Test Files 32 passed (32)`, `Tests 639 passed (639)`. The out-of-range page test now expects `/out of range/`.

## 4. Refactor

- [x] 4.1 Review the changed tests and the signature for clarity without changing behaviour, and keep every test green. Only the smoke test note now points at the archived design; `Tests 9 passed (9)`.

## 5. Consolidation

- [x] 5.1 Run `pnpm test:coverage` 20 times in a row and record that line 37's failure does not appear. At `9bef827`: 20 of 20 exit 0, each `Tests 1402 passed (1402)` and 95.65 % lines.
- [x] 5.2 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm build`, `pnpm test:integration` and `pnpm test:container`, and record each result. All exit 0: verify `Tests 1402 passed (1402)` and `Totals: 19 passed`; integration `Tests 639 passed (639)`; container `Production container smoke test passed.`
- [x] 5.3 Write `docs/changes/harden-back-tests.md` from `docs/templates/change.md`.
- [x] 5.4 Pass Gate 2 (independent review of the diff) and prepare the pull request with the research plan. Gate 2: PASS in round 1, no blockers, independent reviewer. The pull request body carries the research plan.
