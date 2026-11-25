## 1. SDD

- [x] 1.1 Write the task specification and resolve every pending decision (delegated by the requester on 2026-11-25)
- [x] 1.2 Write proposal, delta spec `discount-coupons`, and design
- [x] 1.3 Run `openspec validate add-discount-coupons --strict` and fix any finding

## 2. Red — failing tests (developer writes the tests)

- [ ] 2.1 Developer writes unit tests for `CouponService.createCoupon` with an in-memory repository and a fixed clock: valid creation (uppercase code, `usedCount` 0, `remainingUses`), duplicate code with different casing (409), `expiresAt` not in the future (400)
- [ ] 2.2 Developer writes unit tests for `CouponService.getCoupon`: case-insensitive read with `remainingUses`, unknown code (404)
- [ ] 2.3 Developer writes unit tests for `CouponService.redeemCoupon`: rounded-down discount (1999 → 199/1800), 100% discount, unknown (404), expired (422), expiring at the exact instant (422), exhausted (422), expired and exhausted (422 expired), `usedCount` unchanged on every rejection
- [ ] 2.4 Developer writes schema tests for the Zod contracts: percentage 0/101/10.5, `maxUses` 0, code with 2/33 chars or a space, missing fields, `amountInCents` 0/-1/10.5
- [ ] 2.5 Developer writes HTTP tests (Supertest over `createApp` with an injected in-memory repository) covering status codes, Problem Details `type` values, and response bodies for all three endpoints
- [ ] 2.6 Developer writes integration tests (`*.integration.test.ts`, Testcontainers) for the Prisma repository: persistence, unique conflict, conditional redemption, and two concurrent redemptions competing for the last use
- [ ] 2.7 Run the narrowest tests and confirm they fail for the expected reason; record the commands and output

## 3. Green — minimal implementation

- [ ] 3.1 Add the `Coupon` Prisma model and the additive `add_coupon` migration with `CHECK` constraints; regenerate the Prisma client
- [ ] 3.2 Implement `coupon.schemas.ts` (request and response schemas) and the OpenAPI registration
- [ ] 3.3 Implement `coupon.errors.ts` domain errors extending `HttpProblem`
- [ ] 3.4 Implement the `CouponRepository` interface, the in-memory repository, and the Prisma repository (insert with `P2002` mapping, find by code, conditional `updateMany`)
- [ ] 3.5 Implement `CouponService` with the injected repository and clock
- [ ] 3.6 Implement `coupon.router.ts` and wire it in `src/app/create-app.ts`
- [ ] 3.7 Run the unit, HTTP, and integration tests until green; record the commands and output

## 4. Refactor

- [ ] 4.1 Remove duplication and improve naming without changing behavior; keep all tests green
- [ ] 4.2 Regenerate `openapi.json` with `pnpm openapi:generate` and confirm `pnpm openapi:check` passes

## 5. Consolidation

- [ ] 5.1 Run `pnpm format:check`, `pnpm verify` (typecheck, lint, tests, architecture, `openspec validate --strict`, OpenAPI, skills), `pnpm test:coverage`, and `pnpm build`
- [ ] 5.2 Run `pnpm test:integration` (database behavior changed)
- [ ] 5.3 Run `pnpm test:container` (a new migration changes runtime delivery)
- [ ] 5.4 Write `docs/changes/add-discount-coupons.md` from the template and evaluate the ADR for the atomic redemption strategy (D3)
- [ ] 5.5 Review the branch with `/citi-review-change` and prepare the pull request with `/citi-prepare-pr`
- [ ] 5.6 Obtain explicit confirmation and archive the change
