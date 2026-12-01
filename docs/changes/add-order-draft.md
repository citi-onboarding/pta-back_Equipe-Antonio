---
change_id: add-order-draft
date: 2026-11-30
status: in-progress
owners: [Bruno Rodrigues]
tags: [orders, products, credit, security, openapi, migration]
related_adrs: [ADR-0012]
openspec_change: openspec/changes/archive/2026-11-30-add-order-draft/
---

# Order draft on the server (S2-02)

## Objective

Sellers retype every order into the ERP by hand, look up prices and mistype product codes. This change lets a signed-in seller search active products, create a draft order for a customer of the own portfolio, replace its items with the ERP list prices read on the server, and read it back with the total and the credit position. The order tables carry every RN-12 state, so the next order tasks need no migration for states.

## Change made

- **Tables** (one migration, `20261201001034_add_orders`, only `CREATE`): the `OrderStatus` enum with the eight RN-12 states, and `orders`, `order_items` (one line per order and product) and `order_status_changes` (previous state nullable), with foreign keys, indexes and CHECK constraints on the new tables only.
- **`src/shared/credit/credit.ts`**: `calculateCredit`, `decideNewOrder` and their types moved from the customers service without a change of behavior; the customers module imports them, and no re-export was left. Their tests moved to `credit.test.ts`.
- **`src/modules/products/`**: `GET /api/v1/products?search=` for SELLER, MANAGER and FINANCE, active products only, at most 20, matched by code or description ignoring case and accents.
- **`src/modules/orders/`**: `POST /api/v1/orders` (SELLER, a customer of the portfolio, 201), `PUT /api/v1/orders/{id}/items` (replaces every item) and `GET /api/v1/orders/{id}`; the answers of all three have the same body. The item rules are an active product, one line per product (repeated products are summed), an integer quantity from 1 to 9,999, at most 50 lines, and metre units (`M`, `MT`) flagged `needsReview` without conversion.
- **Wiring**: both routers are mounted after `authenticate` in `create-app.ts`, both OpenAPI modules are registered in `create-api-contract.ts`, and `openapi.json` was regenerated (additive).
- **One existing test edited**: the two `TRUNCATE receivables, customers` statements of `sales-dashboard.repository.integration.test.ts` now list the new order tables, because `orders` has a foreign key to `customers`. No assertion changed.
- **Generated Prisma client**: `src/shared/database/generated/` is versioned, so the new models are part of the diff.

Decisions D1–D6 and P1–P6 of the approved prompt are in `openspec/changes/archive/2026-11-30-add-order-draft/design.md` and ADR-0012. Notable details: the replacement is one transaction that begins with a conditional update of the order row (`status = DRAFT`), which both checks the status and holds the row lock; `PUT` re-checks the customer's eligibility, `GET` never does; two creations for the same customer give two drafts.

## Resulting behavior

- A seller finds active products by code or description (2 to 100 characters); an ADMIN gets 403 and a request without a session 401.
- A seller creates a draft for an eligible customer of the portfolio and gets 201 with status DRAFT, no items, total 0 and the credit position; the order and its first status change (from nothing to DRAFT, with the user and the time) are saved together, or neither is.
- Creating for a customer of another seller, as a seller without a seller code, or as MANAGER, FINANCE or ADMIN is 403 and writes nothing; an unknown customer is 404.
- A customer with an overdue receivable (even with credit left), blocked or inactive is 409 `customer-not-eligible` with the reasons `OVERDUE_RECEIVABLES`, `CUSTOMER_BLOCKED` and `CUSTOMER_INACTIVE`.
- Replacing the items: the price of each line is the ERP list price at that moment (the request cannot carry a price, a subtotal, a total or a discount, and any such key is 400); duplicates are summed; the total is the sum of the subtotals in cents.
- Quantities outside 1 to 9,999, more than 50 items, an undeclared key or a non-UUID id are 400; an inactive or unknown product, a summed quantity above 9,999 or a total above 2,147,483,647 cents are 422 and leave the draft unchanged.
- Only the creator may read or change the order, and only while the customer is in the creator's current portfolio; other sellers, other roles and a seller without a seller code get 403, an unknown order 404.
- An order that is not a DRAFT answers 409 `order-not-draft` to a replacement, with items, total, update time and history unchanged, even when a status change races the replacement.
- Reading shows the stored price, the current description and unit, the total and `credit.availableCents` and `credit.exceedsCents` (the larger of 0 and the total minus the available credit); nothing is blocked by credit in this change.
- A database failure is a 500 with a generic detail, and the log carries no company name, code or CNPJ.

## Impact

- **API**: four new routes, additive; `openapi.json` gained the products and orders paths and the schemas `Order`, `OrderStatus`, `OrderItem`, `CreateOrderRequest`, `ReplaceOrderItemsRequest`, `ProductSearchResult` and `CustomerNotEligibleProblem` and `OrderConflictProblem` (the 409 of the replacement, whose `reasons` are optional because `order-not-draft` has none). The web task S2-03 starts from this contract, so a later rename of a field breaks the web.
- **Database**: one additive migration; no existing table, type or index changes, so it is safe for the deployed environments. The `orders` foreign key to `customers` means a customer with orders can no longer be truncated; only a test needed that.
- **Security**: the price is never read from the request; the portfolio condition is inside the query and the seller code is read on every request; a draft cannot change outside DRAFT, also under concurrency; repositories rethrow database failures with no message and no cause (ADR-0007). Risk was raised to high (D5): Antonio reviews and merges.
- **Business**: RN-04, RN-05, RN-06, RN-08, RN-12, RN-13 and the kickoff rule of 2026-11-25. Not covered here: credit check against the total (S2-04), send to the ERP (S2-05), order list (S2-08), screens (S2-03), PDF order (F19).
- **Compatibility**: the customers behavior, routes and schemas do not change; `customers.router.test.ts`, `customers.openapi.test.ts` and the two customers integration tests pass without an edited line.
- **Merge order**: S2-04 and S2-07 also import `src/shared/credit/credit.ts`; `create-app.ts`, `create-api-contract.ts` and `openapi.json` are shared, so whoever merges second rebases and runs `pnpm openapi:generate` again.
- **Operations**: nothing new to configure; no new environment variable and no new log line.

## Validations executed

Node.js 22.23.5, `VITEST_MAX_WORKERS=2`, on 2026-11-30, on the uncommitted work tree based on `develop` at `474b52c`.

| Command                                                       | Result                                                                                                                                                                                                                                 |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                              | `Lockfile is up to date, resolution step is skipped`                                                                                                                                                                                   |
| `pnpm db:generate`                                            | `Generated Prisma Client (7.10.1)`                                                                                                                                                                                                     |
| `pnpm format:check`                                           | `All matched files use Prettier code style!`                                                                                                                                                                                           |
| `pnpm verify`                                                 | exit 0: typecheck, lint, `Test Files 37 passed (37)`, `Tests 580 passed (580)`, architecture `3 passed (3)`, `spec:validate` `8 passed, 0 failed`, `openapi:check`, `skills:check`                                                     |
| `pnpm test:coverage`                                          | exit 0: statements 96.93%, branches 94.31%, functions 96.63%, lines 97.86% (thresholds 90/90/90/85); the repositories are excluded by `vitest.config.ts`                                                                               |
| `pnpm build`                                                  | exit 0                                                                                                                                                                                                                                 |
| `pnpm test:integration`                                       | exit 0: `Test Files 15 passed (15)`, `Tests 267 passed (267)`                                                                                                                                                                          |
| `pnpm test:container`                                         | exit 0: `Production container smoke test passed.`; the log lists the new migration `20261201001034_add_orders` applied (run at the feature commit; the later contract fix does not touch the migration, the Dockerfile or the runtime) |
| `pnpm openapi:generate` then `pnpm openapi:check`             | `openapi.json` gained 1,094 lines and lost none; the check passes                                                                                                                                                                      |
| `pnpm exec openspec validate --all --strict --no-interactive` | `Totals: 8 passed, 0 failed (8 items)`                                                                                                                                                                                                 |

Concurrency evidence: the integration tests hold the order row with `FOR UPDATE` and `FOR NO KEY UPDATE` in another transaction and show the replacement waiting, run the pair of different replacements 20 times and the replacement against a status change 20 times, and move the status to SENDING while a replacement waits for the lock (409). Mutation check: removing the `status = DRAFT` condition from the update, and checking the status without locking before updating, each made one of these tests fail, and the original code passes.

Metre unit: after `pnpm sync:erp` on the local database (60 products), `SELECT unit, count(*) FROM products GROUP BY unit` returned `CX` 6, `M` 7, `RL` 8 and `UN` 39. `M` is the metre (seven cables), `MT` does not appear and is kept as a safe alias, and `RL` is not treated as metre. The spreadsheet profile `analysis/reports/orders-profile.md` lists the same units (CX 6, M 155, RL 12, UN 47 order lines).

The Red, Green and Refactor commands and results of each slice are in `openspec/changes/archive/2026-11-30-add-order-draft/tasks.md` and in the pull request.

## Related artifacts

- Proposal: `openspec/changes/archive/2026-11-30-add-order-draft/proposal.md`
- Specifications: `openspec/changes/archive/2026-11-30-add-order-draft/specs/order-draft/spec.md` and `openspec/changes/archive/2026-11-30-add-order-draft/specs/product-lookup/spec.md`
- Design: `openspec/changes/archive/2026-11-30-add-order-draft/design.md`
- Tasks: `openspec/changes/archive/2026-11-30-add-order-draft/tasks.md`
- ADR: [ADR-0012](../adr/0012-order-draft-ownership-and-price-snapshot.md); related: [ADR-0004](../adr/0004-seller-assignment-history.md), [ADR-0007](../adr/0007-seller-portfolio-and-credit-figures-on-read.md)
- Approved planning prompt: `prompts/S2-02.md` in the shared workspace (outside this repository)

## Usage

- `GET /api/v1/products?search=cabo` returns `{ products: [{ code, description, unit, listPriceCents }] }`.
- `POST /api/v1/orders` with `{ "customerCode": "C0007" }` creates a draft (201).
- `PUT /api/v1/orders/{id}/items` with `{ "items": [{ "productCode": "P00012", "quantity": 40 }] }` replaces every item; `GET /api/v1/orders/{id}` reads the draft. All routes need a bearer session; the order routes need a SELLER with a seller code.

## Implementation notes

- A stored line price can differ from the current table price; S2-05 reprices at send time (RN-05).
- Two creations for the same customer create two drafts; there is no idempotency key.
- A malformed JSON body is handled by the shared `express.json` error handler and may answer 500 and log the raw text; login is exposed the same way. It is out of scope here and may become its own task.
- Old-seller visibility (ADR-0004) is not part of this change.
