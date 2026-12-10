## Why

Sign-out revokes only the current session. After a dismissal or a leaked token, nothing ends the other sessions of that person (finding S3-34-A3).

## What Changes

- A local command, `pnpm sessions:revoke <email>`, revokes every session of one user.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `user-authentication`: adds the requirement that an operator can revoke every session of a user.

## Impact

- **Business:** an operator can cut off a person's access in one step.
- **Code:** a script, its command in `src/app`, one repository operation and a `package.json` entry.
- **API:** no new route. `openapi.json` is unchanged.
- **Database:** no migration. The command deletes rows of `sessions`.
- **Security:** closes S3-34-A3. The command prints no token and no email.
- **Observability:** the command reports how many sessions it revoked.
- **Documentation:** change summary.

## Out of scope

- Blocking the user from signing in again: the account and its password stay as they are.
- A route or a screen for this (S3-25).
- S3-34-A1.
