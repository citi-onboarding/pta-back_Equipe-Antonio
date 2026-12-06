---
change_id: bound-container-smoke-requests
date: 2026-11-29
status: shipped
owners: [AntonioNetoG]
tags: [delivery, docker, testing]
related_adrs: []
openspec_change: openspec/changes/archive/2026-11-30-bound-container-smoke-requests/
---

# S1-13 follow-up: bounded container smoke test requests

## Objective

Stop `pnpm test:container` from exiting 13 at random after the migrations apply.
Every HTTP request the smoke test makes against the API now has a deadline that
keeps Node alive until it fires.

## Change made

- `scripts/container-health.mjs` exports `fetchPath(origin, path, { timeoutMs })`
  and `requestTimeoutMs` (2 seconds). The deadline is a referenced `setTimeout`
  that aborts an `AbortController` and is cleared when the request settles. A
  request that exceeds it fails with `<path> did not respond within <N> ms.`
  Other errors are rethrown unchanged.
- `scripts/container-health.d.mts` declares the module for the TypeScript test.
- `scripts/test-container.mjs` uses `fetchPath` for its two requests: the
  readiness loop on `/health/ready` and the final check of `/health/live`,
  `/health/ready`, `/openapi.json` and `/docs/`. The 30-attempt loop, the
  cleanup, the network and the images are unchanged.
- `tests/delivery/container-health.test.ts` covers the deadline against a local
  server that never answers, a request that succeeds, and a child process whose
  pending request holds no handle.

## Resulting behavior

- A readiness attempt that gets no response within 2 seconds counts as a failed
  attempt and is retried, up to the same 30 attempts.
- A path in the final check that gets no response within 2 seconds fails the
  gate with a message that names only that path. Because the process no longer
  exits early, the `finally` cleanup runs and removes the smoke containers.
- A request that answers in time behaves as before.

## Impact

No external impact. The API, its contract, `openapi.json`, the database and the
production image are unchanged. Only the local delivery gate changes. A
readiness wait that never succeeds now takes up to about 90 seconds, instead of
hanging or exiting 13.

## Validations executed

All on 2026-11-29 with Node 22.23.5 and Docker Desktop (Docker Engine 29.4.0).

- `pnpm exec vitest run tests/delivery/container-health.test.ts`:
  - Red, first cycle: `Tests  1 failed | 1 passed (2)`. The never-answering
    server case reported `Error: Test timed out in 2000ms.`
  - Green, first cycle, with `AbortSignal.timeout`: `Tests  2 passed (2)`.
  - Red, second cycle: `Tests  1 failed | 2 passed (3)`, with
    `AssertionError: expected 13 to be 1` for the child process.
  - Green and Refactor, second cycle: `Tests  3 passed (3)`.
- `pnpm test:container` with the first-cycle fix (`AbortSignal.timeout`): exit
  13 after 32 seconds, with "Detected unsettled top-level await" on the
  readiness `fetchPath`. The smoke containers were left running and were
  removed by hand. This run reopened the cycle (see Implementation notes).
- `pnpm test:container` with the final fix, three runs in a row: exit 0 in 21,
  18 and 14 seconds. Each printed `14 migrations found in prisma/migrations`,
  `All migrations have been successfully applied.` and
  `Production container smoke test passed.`, and left no smoke container.
- `pnpm format:check`: `All matched files use Prettier code style!`
- `pnpm verify`: exit 0. `pnpm test` reported `Test Files  20 passed (20)` and
  `Tests  260 passed (260)`. `pnpm test:architecture` reported
  `Tests  3 passed (3)`. `pnpm spec:validate` reported
  `Totals: 6 passed, 0 failed (6 items)`. Typecheck, lint, `openapi:check` and
  `skills:check` passed.
- `pnpm test:coverage`: exit 0, `Tests  260 passed (260)`, all files 95.21 %
  statements, 93.49 % branches, 93.26 % functions, 96.52 % lines.
- `pnpm build`: exit 0.
- `openspec validate bound-container-smoke-requests --strict`:
  `Change 'bound-container-smoke-requests' is valid`.

After the archive on 2026-11-30, confirmed by Antonio: `openspec validate --specs --strict`
reported `Totals: 6 passed, 0 failed (6 items)`.

## Related artifacts

- Proposal: [proposal.md](../../openspec/changes/archive/2026-11-30-bound-container-smoke-requests/proposal.md)
- Specifications: Not applicable. The change sets `skip_specs: true` because no
  spec-level behavior changes.
- Design: [design.md](../../openspec/changes/archive/2026-11-30-bound-container-smoke-requests/design.md)
- Tasks: [tasks.md](../../openspec/changes/archive/2026-11-30-bound-container-smoke-requests/tasks.md)
- Origin: the exit 13 recorded in [record-erp-sync-runs.md](record-erp-sync-runs.md).
- ADR: Not applicable. The change bounds two requests in a local test script.
  It changes no system boundary, data contract, dependency, provider or
  security invariant, and it is reversible by a revert.

## Usage

Not applicable. `pnpm test:container` runs as before.

## Implementation notes

- **Why not `AbortSignal.timeout`:** its timer is unreferenced. When the pending
  `fetch` holds no referenced handle, the event loop empties before the deadline
  and Node exits 13, which is the original failure. The first fix used it and
  failed the first real run. A top-level `await` on its abort also exits 13 on
  Node 22.23.5. The child-process test guards this, because a test inside the
  Vitest worker cannot observe exit 13.
- **Open question:** why the readiness `fetch` is left pending without a
  referenced handle, right after the API container starts behind Docker
  Desktop's port publishing on Windows, is not known. The referenced deadline
  bounds the request either way.
- **Timer cleanup and other errors:** the deadline timer is cleared when the
  request settles, and errors other than the deadline are rethrown unchanged.
  Mutation runs first showed both could regress with the three tests still
  green; `harden-back-tests` (S2-23) added a test for each.
