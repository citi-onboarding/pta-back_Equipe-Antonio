## Why

`pnpm test:container` is the delivery gate for the runtime image, its migrations, and its health checks. During S1-13 it exited 13 right after "All migrations have been successfully applied." and passed on an immediate rerun, and the same failure appears twice in the S1-05 evidence. The cause is recorded in `docs/changes/record-erp-sync-runs.md`: the readiness `fetch` in `scripts/test-container.mjs` never settled. Neither `fetch` in the script has a deadline. When the API accepts the connection and does not answer, the promise stays pending, Node exits with code 13 for an unsettled top-level await, the 30-attempt loop never continues, and the `finally` cleanup does not run, so the smoke containers stay up. A gate that fails at random teaches the team to ignore red runs.

## What Changes

- Give every HTTP request of the container smoke test a deadline of 2 seconds per attempt. A request that exceeds it fails like any other failed attempt.
- Keep the readiness loop at 30 attempts with 1 second between them. A timed-out attempt is retried.
- In the final check of `/health/live`, `/health/ready`, `/openapi.json`, and `/docs/`, a request that exceeds the deadline fails with a message that names the path.
- Error messages never include a response body or the `DATABASE_URL`.
- Move the request with a deadline into a small script module so a unit test can prove it without Docker, and add that test under `tests/delivery/`.
- Scope excludes the cleanup, the Docker network, the images, the database readiness loop, running the smoke test in CI, and any API behavior.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. No spec-level behavior changes: the API serves the same contract from the same image. Only the test tool changes. The change sets `skip_specs: true`.

## Impact

- **API** — No contract change. `openapi.json` is unchanged.
- **Database** — No migration.
- **Security** — No change. Error messages name only the request path.
- **Observability** — No runtime change. A hung request now fails the gate with a message that names the path instead of exit 13.
- **Operations** — A failed readiness wait takes up to about 90 seconds instead of hanging. The cleanup runs again after a hung request.
- **Documentation** — The change summary in `docs/changes/bound-container-smoke-requests.md`.
