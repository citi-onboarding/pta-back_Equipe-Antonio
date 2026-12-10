---
change_id: revoke-user-sessions
date: 2026-12-09
status: in-progress
owners: [Bruno Rodrigues]
tags: [authentication, sessions]
related_adrs: []
openspec_change: openspec/changes/archive/2026-12-09-revoke-user-sessions/
---

# S3-34-A3 revoke every session of a user

## Objective

End every session of one person, after a dismissal or a leaked token.

## Change made

A local command, `sessions:revoke`, in the same shape as the other operator scripts, with one repository operation in the authentication module.

## Resulting behavior

- The command revokes every session of the user with the given email, in any letter case, and reports how many.
- Sessions of other users stay live.
- A user without sessions gives `Revoked 0 session(s).` and success.
- An unknown email, a missing or invalid argument, or a database failure ends with exit status 1 and a fixed message.
- The output never holds a token or an email.

## Impact

No new route and no change to `openapi.json`, the database schema or the environment. The command deletes rows of `sessions`.

## Validations executed

| Command                                                    | Result                                                                     |
| ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| `pnpm format:check`                                        | `All matched files use Prettier code style!`                               |
| `pnpm verify` (includes `pnpm typecheck`)                  | exit 0, `Tests 2006 passed (2006)`, OpenSpec `Totals: 30 passed, 0 failed` |
| `pnpm test:coverage`                                       | exit 0, 92.97% lines                                                       |
| `pnpm build`                                               | exit 0                                                                     |
| `DOTENV_CONFIG_PATH=tests/no-dotenv pnpm test:integration` | `Test Files 46 passed (46)`, `Tests 1091 passed \| 2 expected fail (1093)` |
| `openspec validate revoke-user-sessions --strict`          | `Change 'revoke-user-sessions' is valid`                                   |

Before the code, the command tests did not load and both `S3-34-A3` integration tests failed with `expected 1 to be +0`.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-09-revoke-user-sessions/proposal.md)
- [Specification delta](../../openspec/changes/archive/2026-12-09-revoke-user-sessions/specs/user-authentication/spec.md)
- [Design](../../openspec/changes/archive/2026-12-09-revoke-user-sessions/design.md)
- [Tasks](../../openspec/changes/archive/2026-12-09-revoke-user-sessions/tasks.md)
- ADR: Not applicable. A local, reversible command that changes no contract, dependency or session strategy.

## Usage

```bash
pnpm sessions:revoke <email>
```

It acts on the database of `DATABASE_URL`.

## Implementation notes

The person can sign in again with the same password: on a dismissal, remove the account too. No separate planning prompt or Gate 1 was run for this fix: the owner chose to plan it in the working session.
