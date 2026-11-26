## 1. SDD

- [x] 1.1 Review the authentication contract and define the seed scenarios.
- [x] 1.2 Confirm an ERP seller code with at least one assigned customer.

ERP evidence: The authorized customer listing showed an active customer whose
`vendedor` value was `Juliana Freitas`. Use that exact value for the demo seller.

## 2. Red

- [x] 2.1 Write a database integration test for the Prisma seed command covering
      role coverage, sign-in, the seller code, reruns, and the missing password.
- [x] 2.2 Run the focused integration test and record the failing assertions.

Red evidence: `vitest run --config vitest.integration.config.ts src/app/seed-users.integration.test.ts`
reported `5 failed (5)` against a migrated PostgreSQL container. Three scenarios
found zero users, and both missing-password scenarios received exit status `0`
instead of `1`.

## 3. Green

- [x] 3.1 Add the nullable seller code and include the regenerated Prisma client.
- [x] 3.2 Implement email-based provisioning and require the environment password.
- [x] 3.3 Add the `db:seed` shortcut, update `.env.example` and the README, then
      rerun the focused integration test.

Green evidence: `vitest run --config vitest.integration.config.ts src/app/seed-users.integration.test.ts`
reported `5 passed (5)` on Node.js 22 against a migrated PostgreSQL container.
`pnpm db:seed` invoked `prisma db seed` and returned the expected configuration
error when `SEED_DEFAULT_PASSWORD` was blank.

## 4. Refactor

- [x] 4.1 Review the seed for duplication and rerun the focused test.

Refactor evidence: `vitest run --config vitest.integration.config.ts src/app/seed-users.integration.test.ts`
reported `5 passed (5)` after the portfolio test switched to the generated
Prisma `sellerCode` field.

## 5. Consolidation

- [ ] 5.1 Run formatting, `pnpm verify` (including typecheck and strict OpenSpec
      validation), coverage, database integration tests, and build.
- [ ] 5.2 Record validation results and prepare the PR for Bruno's review.
