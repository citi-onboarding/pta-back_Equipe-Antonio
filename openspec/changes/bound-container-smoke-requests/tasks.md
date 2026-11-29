## 1. SDD

- [x] 1.1 Bound the S1-13 follow-up from the review of PR #9: the hung readiness `fetch` behind exit 13 in `pnpm test:container`.
- [x] 1.2 Write the proposal and design, and declare `skip_specs: true` because no spec-level behavior changes.
- [x] 1.3 Run `openspec validate bound-container-smoke-requests --strict` and review the artifacts with the manager. `Change 'bound-container-smoke-requests' is valid`. The manager chose the S1-15 format (`skip_specs: true`) on 2026-11-29.

## 2. Red

- [x] 2.1 The developer writes the delivery test in `tests/delivery/`: a local server that accepts the connection and never answers makes the request fail within its deadline with a message that names the path, and a server that answers 200 resolves the request.
- [x] 2.2 Run the test and record the failure against the current request, which has no deadline. The first run failed on the missing module, so the script's current request moved unchanged into `scripts/container-health.mjs` (the smoke script still uses its own copy). `pnpm exec vitest run tests/delivery/container-health.test.ts` — `Tests  1 failed | 1 passed (2)`: the never-answering server case reports `Error: Test timed out in 2000ms.` This shows that the request has no deadline. It does not reproduce exit 13, because the open socket and the Vitest worker keep Node alive; task 2.3 covers exit 13.

- [x] 2.3 Reopened after the first `pnpm test:container` run on this branch still exited 13 (see design.md, Context). The developer adds a test that runs the request in a child process with a fake `fetch` that honors the abort signal and holds no handle: the child must exit 1 with the deadline message, not 13.
- [x] 2.4 Run the test and record that it fails against the `AbortSignal.timeout` deadline. `pnpm exec vitest run tests/delivery/container-health.test.ts` — `Tests  1 failed | 2 passed (3)`: `AssertionError: expected 13 to be 1`.

## 3. Green

- [x] 3.1 Give the request in `scripts/container-health.mjs` a deadline with `AbortSignal.timeout`, and use it for both requests in `scripts/test-container.mjs`, keeping the 30-attempt loop. The test's server handler is typed as `RequestListener`, because `pnpm typecheck` rejected the untyped handler.
- [x] 3.2 Run the test and record that it passes. `pnpm exec vitest run tests/delivery/container-health.test.ts` — `Tests  2 passed (2)`. `pnpm typecheck` passes.

- [x] 3.3 Replace `AbortSignal.timeout` with a referenced `setTimeout` that aborts an `AbortController`, cleared when the request settles.
- [x] 3.4 Run the tests and record that they pass. `pnpm exec vitest run tests/delivery/container-health.test.ts` — `Tests  3 passed (3)`.

## 4. Refactor

- [x] 4.1 Review the module, the script, and the test for clarity without changing behavior, and keep the test green. No structural change was needed: the module holds one function and the script changed only its two requests. `pnpm exec vitest run tests/delivery/container-health.test.ts` — `Tests  2 passed (2)`.

- [x] 4.2 Review the module and the tests again after the second cycle, and keep the tests green. No structural change was needed. `pnpm exec vitest run tests/delivery/container-health.test.ts` — `Tests  3 passed (3)`.

## 5. Consolidation

- [x] 5.1 Run `pnpm test:container` three times in a row with Docker running, and record each result. Exit 0 in 21, 18 and 14 seconds, each with `Production container smoke test passed.` and no smoke container left; recorded in the change summary.
- [x] 5.2 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, and `pnpm build`. All exited 0; recorded in the change summary.
- [x] 5.3 Write `docs/changes/bound-container-smoke-requests.md` from `docs/templates/change.md`, and record in `docs/changes/record-erp-sync-runs.md` that a run record counts saved items, not read items.
- [x] 5.4 Review the branch against the repository rules and prepare the pull request.
