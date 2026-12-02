## 1. SDD

- [x] 1.1 Review proposal, design and the `order-draft` and `product-lookup` specs against `prompts/S2-02.md`; run `openspec validate add-order-draft --strict`
- [x] 1.2 Confirm the plan with the user before the first Red

## 2. Red (developer writes the failing tests first, one slice at a time)

- [x] 2.1 Credit move: `src/shared/credit/credit.test.ts` with the moved `describe` blocks (T19)
- [x] 2.2 Migration and schema test (T01)
- [x] 2.3 Products module tests: unit and integration (T02, T03)
- [x] 2.4 Orders create and read tests (T04, T05, T06, T10, T14)
- [x] 2.5 Orders replace-items tests (T07, T08, T09, T11, T12, T13, T15, T16, T17, T18, T22)
- [x] 2.6 Wiring, contract and generic error tests (T20, T21)

## 3. Green

- [x] 3.1 Move `calculateCredit` and `decideNewOrder` to `src/shared/credit/credit.ts`; repoint customers imports; no re-export
- [x] 3.2 Add the Prisma models and the additive migration (create only); edit the two `TRUNCATE` lines of the sales-dashboard integration test
- [x] 3.3 Implement the `products` module (schemas, service, repository, router, OpenAPI)
- [x] 3.4 Implement the `orders` module (schemas, service, repository, router, OpenAPI)
- [x] 3.5 Wire both routers after `authenticate` in `create-app.ts`, register the OpenAPI modules and regenerate `openapi.json`
- [x] 3.6 Check the metre unit values after a synchronization and record them for the PR

## 4. Refactor

- [x] 4.1 Remove duplication and leftovers (placeholder `it.todo` file from `gen:module`), keeping every test green
- [x] 4.2 Confirm the customers router, openapi and integration tests are unchanged

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm build`, `pnpm test:integration`, `pnpm test:container` and `pnpm openapi:check`
- [x] 5.2 Run `openspec validate --all --strict`
- [x] 5.3 Write `docs/changes/add-order-draft.md`, ADR-0012 and the two index rows (`citi-close-change`)
- [ ] 5.4 After explicit user confirmation, archive the change; then commit with `[task:S2-02]`
- [ ] 5.5 Run gate 2 in a new session (`/citi-gate2 S2-02`) and prepare the PR with the research and the metre-unit finding
