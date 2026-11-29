## Context

See [proposal.md](proposal.md) for the motivation. `scripts/test-container.mjs` builds the images, starts PostgreSQL, applies the migrations, starts the API, and then calls `fetch` twice: in a 30-attempt readiness loop on `/health/ready`, and once for each of four paths. The script runs its work at the top level of the module, so importing it starts Docker. A pending top-level `await` does not keep Node alive by itself: when no referenced handle remains, Node exits with code 13. The first run of `pnpm test:container` on this branch, with a deadline from `AbortSignal.timeout`, still exited 13 on the readiness `fetch`, 32 seconds into the run and before the deadline could fire. The timer of `AbortSignal.timeout` is unreferenced by design, so a `fetch` that is pending without holding a referenced handle lets the event loop empty first. Why the `fetch` holds no handle is not known; the deadline must not depend on it.

## Goals / Non-Goals

**Goals:**

- No HTTP request of the smoke test can stay pending forever.
- A unit test proves the deadline without Docker.

**Non-Goals:**

- Deadlines on the Docker commands, which `execFileSync` already runs to completion or failure.
- Reading or checking response bodies.

## Decisions

- **A referenced `setTimeout` that aborts an `AbortController` on each request.** The timer keeps the process alive until the deadline, aborts the request, and is cleared as soon as the request settles, so it never delays a successful run. Alternatives rejected:
  - `AbortSignal.timeout`. Its timer is unreferenced, so it cannot fire when the pending `fetch` is the last thing the process waits on, which is the failure this change exists to fix. Reproduced on Node 22.23.5: a top-level `await` on its abort exits 13.
  - An overall deadline for the whole readiness loop. It would still leave a single request able to consume the loop, and the retry count would stop meaning anything.
- **2 seconds per attempt.** A ready API answers `/health/ready` in milliseconds on the local network. Two seconds leaves room for a slow first response after startup. The worst case for the readiness loop is 30 × (2 s + 1 s), about 90 seconds.
- **Extract the request into `scripts/container-health.mjs`.** The smoke script cannot be imported by a test, because importing it runs Docker. The new module exports one function that requests a path with a deadline and turns a timeout into an error that names the path. It stays plain JavaScript like the other scripts, with a `.d.mts` declaration for the TypeScript test, as `check-agent-skills.mjs` does. Alternative rejected: test the deadline only by running the smoke test against a stopped API. That needs Docker, does not run in `pnpm test`, and cannot reproduce a server that accepts and never answers.
- **Test the deadline in a child process with a fake `fetch`.** The fake honors the abort signal and holds no handle, which is the condition behind exit 13. The child's exit code tells a timed-out request (1) from an unsettled one (13). A test inside the Vitest worker cannot see exit 13, because the worker keeps its own handles alive.
- **The error message names only the path and the deadline.** It does not include the response, the cause, or the URL with its host, so nothing from the environment reaches the output.

## Risks / Trade-offs

- **A slower machine could exceed 2 seconds on a healthy API** → The readiness loop retries a timed-out attempt, so only the final four-path check depends on a single attempt, and it runs after readiness succeeded.
- **A readiness wait that never succeeds is now bounded** → At most about 90 seconds, 30 × (2 s + 1 s), when every attempt times out. A refused connection still fails at once, so that wait stays at about 30 seconds. The deadline only shortens an attempt.

## Open Questions

- Why the readiness `fetch` is left pending without a referenced handle. It happens right after the API container starts, behind Docker Desktop's port publishing on Windows. The referenced timer bounds the request either way, so the answer does not change the approach.

## Migration Plan

Not applicable. The change touches only a local test tool. Rollback is a revert of the merge commit.
