---
change_id: add-refused-product-codes
date: 2026-12-01
status: in-progress
owners: [Bruno Rodrigues]
tags: [orders, openapi, errors]
related_adrs: []
openspec_change: openspec/changes/archive/2026-12-01-add-refused-product-codes/
---

# Refused product codes in the order item errors (S2-02 follow-up)

## Objective

The review of PR #21 found that when the replacement of order items is refused with 422 because of a product, the answer does not say which product it was, and the web (S2-03) starts from this contract. The goal is to name the refused products before the contract is consumed.

## Change made

- `PUT /api/v1/orders/{id}/items`: a 422 for inactive or unknown products is now a problem of type `product-not-available` with `productCodes`, the sorted list of every refused code. A 422 for a summed quantity above 9,999 is now of type `quantity-too-large` with `productCodes`, the sorted list of every such code.
- Every product is checked before the total is summed, so a refused product is reported even after a line that alone would overflow the total; the answer no longer depends on the order of the lines.
- The 422 for more than 50 lines and for a total above 2,147,483,647 cents is unchanged and carries no codes.
- OpenAPI: the schema `OrderRuleProblem` (`productCodes` optional) documents the 422 of the replacement; `openapi.json` was regenerated.
- The main spec `order-draft` is updated through a MODIFIED delta (the requirement "Replace the items of a draft", with a new scenario for the refused products after an overflowing line).

## Resulting behavior

- Replacing with an inactive product, an unknown code and a valid one answers 422 `product-not-available` with `productCodes` listing only the inactive and the unknown code, sorted, and the draft is unchanged.
- Replacing with a valid line that alone overflows the total, followed by two inactive products and an unknown code, answers 422 `product-not-available` with the three codes, not the overflow.
- Replacing with two products whose summed quantities are above 9,999 answers 422 `quantity-too-large` with both codes, sorted.
- A request with more than 50 lines, or whose total does not fit, still answers 422 without product codes.

## Impact

- **API**: additive on the error body (new `type` values and one extra key on two existing 422 answers); no status code changes. S2-03 can point at the lines with `productCodes`.
- **Database**: none. **Security**: product codes come from the request and are not personal data; the 403 and 404 behavior is unchanged. **Operations**: nothing new is logged.
- The PR of S2-02 (#21) carries this change, so the contract is complete when the web starts.

## Validations executed

Node.js 22.23.5, `VITEST_MAX_WORKERS=2`, on 2026-12-01, on the uncommitted work tree based on the S2-02 branch at `df80dba`.

| Command                                       | Result                                                                                                                                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm format:check`                           | `All matched files use Prettier code style!`                                                                                                                       |
| `pnpm verify`                                 | exit 0: `Test Files 37 passed (37)`, `Tests 585 passed (585)`, architecture `3 passed (3)`, `spec:validate` `10 passed, 0 failed`, `openapi:check`, `skills:check` |
| `pnpm test:coverage`                          | exit 0: statements 96.97%, branches 94.36%, functions 96.66%, lines 97.89% (thresholds 90/90/90/85)                                                                |
| `pnpm build`                                  | exit 0                                                                                                                                                             |
| `pnpm test:integration`                       | exit 0: `Test Files 15 passed (15)`, `Tests 268 passed (268)`                                                                                                      |
| `pnpm openapi:generate`, `pnpm openapi:check` | the check passes after the regeneration                                                                                                                            |
| `pnpm test:container`                         | Not applicable: no migration, Dockerfile, health check or delivery change                                                                                          |

Red evidence: `vitest run src/modules/orders` before the code: 5 failed, 153 passed (`expected 'about:blank' to be 'https://node-boilerplate.dev/problems/…'`, and the 422 of the contract without `OrderRuleProblem`). Green: 158 passed. After the refactor (a dead branch of `priceItems` removed): 158 passed and the coverage above.

## Related artifacts

- Proposal, design, tasks and delta spec: `openspec/changes/archive/2026-12-01-add-refused-product-codes/`
- ADR: Not applicable. The change adds a detail to the body of two existing error answers and moves the order of two checks inside one function; it does not change a durable boundary, a data contract of the database, a dependency or a security invariant, and it is reversible without migration. The decisions are recorded in the `design.md`.
- Previous change: `docs/changes/add-order-draft.md` and ADR-0012

## Usage

An error of type `https://node-boilerplate.dev/problems/product-not-available` or `https://node-boilerplate.dev/problems/quantity-too-large` carries `productCodes`, for example `{ "status": 422, "type": ".../product-not-available", "productCodes": ["NOPE", "POFF"] }`.

## Implementation notes

Not applicable.
