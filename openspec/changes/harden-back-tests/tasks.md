## 1. SDD

- [x] 1.1 Bound the task S2-23 from the task card, `docs/changes/bound-container-smoke-requests.md` ("Not covered by a test") and the measured cause of the unstable test (design.md).
- [x] 1.2 Write the proposal and design, and declare `skip_specs: true` because no spec-level behaviour changes.
- [x] 1.3 Run `openspec validate harden-back-tests --strict` and pass Gate 1 (independent review of the plan). `Change 'harden-back-tests' is valid`; Gate 1 passed in its first round on 2026-12-05.

## 2. Red

- [ ] 2.1 The developer writes the container-health test that the deadline timer is cleared when the request settles, with a response and with another error. Run it against the current module (expected to pass), then against a temporary mutation without `clearTimeout`, and record the failure.
- [ ] 2.2 The developer writes the container-health test that an error other than the deadline is rethrown as the same object. Run it against the current module, then against a temporary mutation that wraps or replaces the error, and record the failure.
- [ ] 2.3 Record the unstable test failing against the unchanged test under CPU load (`expected 'late' to be 'rejected'`, 5 of 15 runs on 2026-12-05).
- [ ] 2.4 The developer writes the type assertion for `saveCustomers` (the lease parameter is `Lease`, and a call without a lease does not compile). Run `pnpm typecheck` and record the failure against the optional parameter.

## 3. Green

- [ ] 3.1 Change the deadline of "resolves with the response when the API answers" from 200 ms to 1 s.
- [ ] 3.2 Rewrite the database test so its window starts when the test server receives the connection, with a separate ceiling. Run it 15 times under the same CPU load (no failure), and against a temporary mutation without `connectionTimeoutMillis` (it fails).
- [ ] 3.3 Make `lease` required and `checkpoint` `PageCheckpoint | undefined` in `saveCustomers`. Give the integration tests that save customers a lease, then run `pnpm typecheck` and `pnpm test:integration`.

## 4. Refactor

- [ ] 4.1 Review the changed tests and the signature for clarity without changing behaviour, and keep every test green.

## 5. Consolidation

- [ ] 5.1 Run `pnpm test:coverage` 20 times in a row and record that line 37's failure does not appear.
- [ ] 5.2 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm build`, `pnpm test:integration` and `pnpm test:container`, and record each result.
- [ ] 5.3 Write `docs/changes/harden-back-tests.md` from `docs/templates/change.md`.
- [ ] 5.4 Pass Gate 2 (independent review of the diff) and prepare the pull request with the research plan.
