---
change_id: seed-test-users
date: 2026-11-26
status: shipped
owners: [Alam Menezes]
tags: [authentication, seed, demo]
related_adrs: []
openspec_change: openspec/changes/archive/2026-11-30-seed-test-users/
---

# S1-06 test user provisioning

## Objective

Give the team test and demo accounts for all four portal roles. Assign the demo
seller to an existing ERP customer portfolio.

## Change made

The Prisma seed reads its account list from `prisma/seed-users.ts` and uses the
S1-01 password hashing helper. It normalizes each email to lowercase before
looking up the unique email key and persisting new accounts. That matches the
sign-in lookup and the database check on email casing. The unique key also
protects concurrent seed runs from inserting the same account twice. The
additive migration stores the ERP assignment in `users.seller_code`.

## Resulting behavior

- The first successful run creates one seller, manager, finance, and admin
  account with distinct salted scrypt hashes. All four can sign in with the
  password supplied to the seed.
- Mixed-case emails in the account list are stored in lowercase and can be
  entered in either case at sign-in.
- A repeat run preserves existing accounts and their credentials.
- A missing, blank, or shorter than 16 characters `SEED_DEFAULT_PASSWORD` fails before any account writes.
- The demo seller stores the confirmed ERP `vendedor` value. The other three
  accounts have no seller code.

## Impact

- API: The sign-in request, response, and OpenAPI contract stay compatible.
- Database: Apply the additive migration before seeding. Existing users keep
  their credentials. The previous API version can run with the column present.
- Operations: Configure the password outside version control and explicitly run
  the seed against the intended test or demo database.
- ADR: Not applicable. The nullable field follows the existing ERP seller
  representation. The seed adds a local operation without a new external
  contract, provider, or authentication policy.

## Validations executed

| Command                                                                                   | Result                                                                                                                                                      |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vitest run --config vitest.integration.config.ts src/app/seed-users.integration.test.ts` | Red reported `5 failed (5)`. Green and Refactor each reported `5 passed (5)`.                                                                               |
| `pnpm db:seed`                                                                            | With a blank password, invoked the Prisma seed and returned `Set SEED_DEFAULT_PASSWORD before running the seed.`                                            |
| `pnpm format:check`                                                                       | `All matched files use Prettier code style!`                                                                                                                |
| `pnpm verify`                                                                             | Typecheck and lint exited successfully. 99 unit tests, 3 architecture tests, and 3 strict OpenSpec items passed. OpenAPI and skills checks succeeded.       |
| `pnpm test:coverage`                                                                      | 99 tests passed. Lines 96.45%, branches 90.62%, statements 95.94%, functions 94.59%.                                                                        |
| `pnpm build`                                                                              | TypeScript typecheck and production compilation exited successfully.                                                                                        |
| `pnpm test:integration`                                                                   | `32 passed (32)` across 3 files against PostgreSQL.                                                                                                         |
| `pnpm test:container`                                                                     | First run returned Prisma `P1001` while connecting to PostgreSQL. The retry applied all 3 migrations and reported `Production container smoke test passed.` |

### Review follow-up

- `pnpm test:integration src/app/seed-users.integration.test.ts -t normalizes --hookTimeout=240000` exposed the unnormalized input before the fix. The seed returned status `1`, and a direct mixed-case insert violated `users_email_normalized_check`.
- `pnpm test:integration src/app/seed-users.integration.test.ts --hookTimeout=240000` reported `6 passed (6)` after the fix and again after sharing the test app setup.
- `pnpm test:integration` reported `33 passed (33)` across 3 files.
- `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, and `pnpm build` exited successfully. Coverage remained at 96.45% lines and 90.62% branches.

Minimum seed password length (review of 2026-11-26): Red `2 failed | 6 passed
(8)`, because the seed accepted a 15-character password and exited 0. Green
`8 passed (8)`; the full integration suite reported `35 passed (35)`.

After the archive on 2026-11-30, confirmed by Antonio: `openspec validate --specs --strict`
reported `Totals: 6 passed, 0 failed (6 items)`.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-11-30-seed-test-users/proposal.md)
- [Test user provisioning specification](../../openspec/changes/archive/2026-11-30-seed-test-users/specs/test-user-provisioning/spec.md)
- [Design](../../openspec/changes/archive/2026-11-30-seed-test-users/design.md)
- [Tasks and TDD evidence](../../openspec/changes/archive/2026-11-30-seed-test-users/tasks.md)
- Consolidated specification: [test-user-provisioning](../../openspec/specs/test-user-provisioning/spec.md)
- ADR: Not applicable. See Impact.

## Usage

Set `DATABASE_URL` and `SEED_DEFAULT_PASSWORD` as described in the [README](../../README.md#seed-test-users).
Run `pnpm db:migrate:deploy` and `pnpm db:seed` against the intended test or demo
database from a development checkout with dependencies installed.

## Implementation notes

Add future account definitions to `prisma/seed-users.ts`. Existing accounts are
preserved, so a seed run does not rotate their passwords.
