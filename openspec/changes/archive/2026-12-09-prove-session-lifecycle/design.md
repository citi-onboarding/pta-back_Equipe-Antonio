## Context

See proposal.md. `createApp` hands the function reference `Date.now` to the authentication service, and `vitest.integration.config.ts` does not set `restoreMocks`.

## Goals / Non-Goals

**Goals:**

- Prove the behaviour through HTTP, with the real application, service, repository and Postgres.
- Make each finding an executable test that its fix turns on by removing `.fails`.

**Non-Goals:**

- Changing production code.
- Replacing the existing authentication tests.

## Decisions

- **Controlled clock:** spy on `Date.now` before building the application and restore it in `finally`. Time only moves forward from the real current time, and no test waits. Injecting a clock option into `createApp` would change production code.
- **One container per file,** with sessions and sign-in attempts deleted before each test, because every request shares one client address.
- **Sign-in failure after the reservation (T04):** a database trigger that rejects the session insert. Replacing the repository would mock part of the system under test.
- **Environment already carries `SESSION_MAX_HOURS=12`:** it is ignored today and pins T06 and T07 once A1 reads it.
- **Probes at 11 hours and at 12 hours plus one minute,** never exactly at 12 hours: the creation date added by A1 may come from the database clock.
- **No assertion on the intermediate hourly calls of T06 and T07,** so they fail only for the finding. T03 asserts the hourly renewal.
- **Revocation command shape (T11):** `scripts/revoke-user-sessions.ts <email>`, exit status 0 and no output with tokens or addresses. The A3 change may adapt it.

## Risks / Trade-offs

- [`it.fails` passes on any error, including a broken setup] → each one is run once as `it`, and the failure message must be the expected assertion.
- [A test that passes at once proves nothing] → each test is run against a temporary mutation of the production code, which is then reverted.
