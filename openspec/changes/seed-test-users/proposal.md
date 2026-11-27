## Why

S1-06 gives the DistriLux team predictable accounts for testing sign-in and
demonstrating each portal role. The demo seller needs a customer portfolio so
the team can exercise seller-specific behavior with ERP data.

## What Changes

- Provision one test account per role through the existing Prisma seed, keyed
  by email, using the existing password hash and `SEED_DEFAULT_PASSWORD`.
- Store the test seller's confirmed ERP code on the user with an additive
  migration. Keep account definitions in a separate list for future additions.
- Expose `pnpm db:seed` and document database setup and seed execution.
- Keep ERP synchronization, portfolio authorization, user-management endpoints,
  and importing the pending roster outside this change.

## Capabilities

### New Capabilities

- `test-user-provisioning`: Repeatable, environment-configured provisioning of
  sign-in accounts for all four portal roles.

### Modified Capabilities

None.

## Impact

- Database: An additive nullable seller code on `users` supports existing users.
- Security: The seed requires an operator-supplied password and persists only
  salted hashes. Operators run it against the intended test or demo database.
- Observability: Failures must identify configuration problems without printing
  passwords or hashes.
- API: The sign-in contract stays compatible. Documentation covers the seed
  command and its prerequisites.
