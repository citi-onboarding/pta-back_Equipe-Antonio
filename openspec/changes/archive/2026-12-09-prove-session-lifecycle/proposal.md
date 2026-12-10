## Why

The session guards every private route, and parts of its behaviour are proven only in unit tests or not at all (task S3-34). An audit on 2026-12-07 also found three gaps: a session in use never expires (A1), the sign-in response and the private routes do not forbid caching (A2), and nothing revokes all sessions of one person (A3).

## What Changes

- Add integration tests against a real Postgres, with a controlled clock, for the address limit and the end of the window (T01, T02), hourly renewal and idle expiry (T03), a sign-in that fails after the attempt is reserved (T04), and a safe request log (T05).
- Record the three findings as executable `it.fails` tests: the maximum session lifetime (T06, T07), `Cache-Control: no-store` (T08, T09, T10) and the revocation of every session of one user (T11).
- Add a test helper that creates a user with a live session directly in the database (`tests/support/test-sessions.ts`).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. No behaviour changes, so the change sets `skip_specs: true`, as `harden-back-tests` did. T01 to T05 trace to existing `user-authentication` scenarios. T06 to T11 are known-defect markers: the spec delta of each one belongs to its `fix/s3-34-*` change, which also removes the `.fails`.

## Impact

- **Business:** sign-in, throttling and session lifetime are proven end to end, and the three gaps stay visible until they are fixed.
- **Code:** `src/modules/auth/auth-session-lifecycle.integration.test.ts` and `tests/support/test-sessions.ts`, both new. No production file changes.
- **API:** no change. `openapi.json` is unchanged.
- **Database:** no migration.
- **Security:** no change in behaviour. The tests use only users created inside the test container.
- **Observability:** no change.
- **Documentation:** `docs/changes/prove-session-lifecycle.md`.

## Out of scope

- The fixes for A1, A2 and A3, including `SESSION_MAX_HOURS`, the migration, the no-store middleware and the revocation script.
- Hashing the client address with a server secret (S3-23), account recovery and the admin users screen (S3-25).
- Editing or moving the existing authentication tests.
