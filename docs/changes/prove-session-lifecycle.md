---
change_id: prove-session-lifecycle
date: 2026-12-09
status: in-progress
owners: [Bruno Rodrigues]
tags: [authentication, sessions, tests]
related_adrs: []
openspec_change: openspec/changes/archive/2026-12-09-prove-session-lifecycle/
---

# S3-34 proof of sign-in, throttling and session lifetime

## Objective

Prove sign-in, throttling and session lifetime end to end against a real Postgres, and record the three known gaps as executable tests.

## Change made

Tests only. A new integration file drives the real application with a controlled clock, and a helper creates a user with a live session directly in the database. The three findings are `it.fails` tests, so each fix turns its own tests on by removing `.fails`:

| Finding                                                | Severity | Tests | Observed today                                                                    | Expected                     | Fix branch                                                             |
| ------------------------------------------------------ | -------- | ----- | --------------------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------- |
| S3-34-A1: no maximum session lifetime                  | medium   | 2     | a session used hourly answers 200, and signs out with 204, 12 hours after sign-in | 401                          | `fix/s3-34-a1`                                                         |
| S3-34-A2: responses may be cached                      | medium   | 3     | no `Cache-Control` on sign-in, current user or a private route                    | `no-store`                   | fixed in [forbid-api-response-caching](forbid-api-response-caching.md) |
| S3-34-A3: no way to revoke every session of one person | medium   | 1     | the revocation command does not exist                                             | the command revokes them all | fixed in [revoke-user-sessions](revoke-user-sessions.md)               |

## Resulting behavior

No behaviour changes. The tests now prove that:

- 20 failed sign-ins from one address block the right password with `429` until the window ends.
- An email stays blocked until the last second of its window, and signs in right after it.
- A session used every hour stays alive and ends after two idle hours.
- When creating the session fails, the answer is `500`, no session exists and both attempt counters are kept.
- The request log of sign-in, failure, current user and sign-out holds no token, password or email.

## Impact

No external impact: no production file, API, `openapi.json`, database or environment change.

For the fix plans: the A1 fix changes sessions and a table, and the A3 fix deletes a person's sessions by email, so both touch sign-in and should reassess the risk as high. The task counts a session that stays valid after expiring as severe, so the project manager may want to reclassify A1.

## Validations executed

Node 22.23.5, `VITEST_MAX_WORKERS=2`.

| Command                                                                                                                 | Result                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `vitest run --config vitest.integration.config.ts src/modules/auth/auth-session-lifecycle.integration.test.ts`, 3 times | `Tests 5 passed \| 6 expected fail (11)` each time                                                      |
| `pnpm format:check`                                                                                                     | `All matched files use Prettier code style!`                                                            |
| `pnpm verify` (includes `pnpm typecheck`)                                                                               | exit 0, `Tests 1993 passed (1993)`, OpenSpec `Totals: 29 passed, 0 failed (29 items)` after the archive |
| `pnpm test:coverage`                                                                                                    | exit 0, `Tests 1993 passed (1993)`, 92.96% lines                                                        |
| `pnpm build`                                                                                                            | exit 0                                                                                                  |
| `DOTENV_CONFIG_PATH=tests/no-dotenv pnpm test:integration`                                                              | `Test Files 46 passed (46)`, `Tests 1085 passed \| 6 expected fail (1091)`                              |
| `openspec validate prove-session-lifecycle --strict`                                                                    | `Change 'prove-session-lifecycle' is valid`                                                             |

A first `pnpm test:integration` run, which loaded the developer's local `.env`, failed 7 tests of `sync-erp-command.integration.test.ts` because that file's `ORDER_PRICE_QUOTE_SECRET` is shorter than 32 characters. This change does not touch those tests, and CI has no `.env`.

Each new test was also run against a temporary mutation of the production code, reverted afterwards:

| Test          | Mutation                                          | Failure                             |
| ------------- | ------------------------------------------------- | ----------------------------------- |
| T01           | address limit of 21                               | expected 429, got 200               |
| T02           | window of 16 minutes                              | `Retry-After` expected 900, got 960 |
| T03           | renewal without writing the deadline              | expected 200, got 401               |
| T04           | email count cleared in an earlier transaction     | the email counter is gone           |
| T05           | sign-in logs the issued token                     | the log contains the token          |
| T06, T07      | renewal without writing the deadline              | `it.fails` turns red                |
| T08, T09, T10 | `no-store` on every response                      | `it.fails` turns red                |
| T11           | temporary script that deletes the user's sessions | `it.fails` turns red                |

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-09-prove-session-lifecycle/proposal.md)
- Specifications: Not applicable (`skip_specs: true`); the tests trace to [`user-authentication`](../../openspec/specs/user-authentication/spec.md)
- [Design](../../openspec/changes/archive/2026-12-09-prove-session-lifecycle/design.md)
- [Tasks](../../openspec/changes/archive/2026-12-09-prove-session-lifecycle/tasks.md)
- ADR: Not applicable. The change adds tests and takes no decision about a system boundary, data contract, dependency or security invariant. The maximum session lifetime is decided in the A1 fix.

## Usage

Not applicable: tests only.

## Implementation notes

- `createApp` keeps the `Date.now` reference, so a test must spy on the clock before building the application.
- `it.fails` passes on any error. Each one was first run as a plain test to confirm that it fails on its finding.
- The A3 test fixes the command as `scripts/revoke-user-sessions.ts <email>`, exit status 0 and no token or email in the output. The fix may adapt it.
