## 1. SDD

- [x] 1.1 Review the proposal, the design and the modified `order-draft` requirement; run `openspec validate add-refused-product-codes --strict`

## 2. Red

- [x] 2.1 Service tests: `productCodes` and type for inactive or unknown products (alone, mixed, several), for a summed quantity above 9,999 (several codes), and the refused product reported after a line that overflows the total
- [x] 2.2 Integration test through the route: the 422 body carries `type` and `productCodes`, and the draft is unchanged
- [x] 2.3 Contract test: the 422 of the replacement documents `productCodes`

## 3. Green

- [x] 3.1 Collect and throw the refused product codes before summing the total, and the quantity codes, in `orders.service.ts`
- [x] 3.2 Document the problem in `orders.openapi.ts` and regenerate `openapi.json` with `pnpm openapi:generate`

## 4. Refactor

- [x] 4.1 Remove duplication in the two checks, keeping every test green

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm build`, `pnpm test:integration` and `pnpm openapi:check`
- [x] 5.2 Write `docs/changes/add-refused-product-codes.md`; evaluate the ADR (expected: Not applicable, an additive detail of an error body)
- [ ] 5.3 After explicit user confirmation, archive the change; commit with `[task:S2-02]`
- [ ] 5.4 Run gate 2 again (`/citi-gate2 S2-02`) and update the PR
