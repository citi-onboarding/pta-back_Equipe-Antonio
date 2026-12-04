---
change_id: add-order-tracking
date: 2026-12-02
status: in-progress
owners: [Bruno Rodrigues]
tags: [orders, security, rn-08, rn-12, rn-13, openapi]
related_adrs: [ADR-0017]
openspec_change: openspec/changes/archive/2026-12-02-add-order-tracking/
---

# Order list and order detail by role (S2-08)

## Objective

A seller phones the office to ask whether an order went through. This change gives the portal the list of orders with their status and one order with its items and status history, each user seeing only what the role allows (US-009, US-010).

## Change made

- **`GET /api/v1/orders`** (new): 20 orders per page, newest first and then by id, with filters `customer`, `status` and `seller`.
- **`GET /api/v1/orders/{id}`** (wider): readable by SELLER, MANAGER and FINANCE under the visibility rule, answering the new `OrderDetail` schema, which adds `history` and makes `credit` nullable. `Order`, the body of `POST` and `PUT`, is unchanged.
- **Visibility** is one condition of the database query, shared by the list, its count and the detail: for a seller, orders created by the user or of a customer currently in the seller's portfolio, combined with the filters through `AND`.
- **Write routes** keep the creator-only rule of ADR-0012.
- **No migration.** The list queries were measured instead (see Implementation notes).
- **Tests rewritten** where they stated the old read rule (403 for anyone but the creator, and a `GET` body equal to the `PUT` body).

## Resulting behavior

- A SELLER sees the orders the seller created and those of customers currently in the seller's portfolio. After a transfer the new seller sees the whole history and the former seller keeps seeing what that seller created.
- A seller reading an order of a customer outside the own portfolio gets `credit: null`; the customer's receivables are not read.
- MANAGER and FINANCE see every order, with the credit position, and may filter by the exact seller code stored when the order was created. A portfolio transfer does not change that code.
- A SELLER sending `seller` gets 400. ADMIN and a SELLER with a missing or empty seller code get 403 when the request is valid. An order that does not exist or may not be seen is 404 with the same problem.
- The history lists every status change in order, with who made it as `name` (the seller code, or `null`) and `role`, the date and time, and the note as stored.

## Impact

- **API contract (consumers):** S2-09 consumes the list and the detail. S2-03 sees `history` on the detail, and `credit: null` where the route used to answer 403. MANAGER and FINANCE now read the detail, and a seller who may not see an order gets 404 instead of 403. The detail has no `createdAt`, `seller` or `erpOrderNumber`.
- **Security:** this change decides who sees each order. No e-mail is selected or returned, and database failures stay generic.
- **Database:** no schema change.
- **Pending ERP data:** `erpOrderNumber` is `null` until S2-05 fills it.
- **Parallel work:** S2-04 (PR #27) and S2-15 (PR #25) also edit the orders module or `openapi.json`; whoever merges second rebases and regenerates the contract.

## Validations executed

Run on 2026-12-02 with Node 22 and pnpm 12.5.1, on `648237f` plus this change, with `VITEST_MAX_WORKERS=2`.

| Command                                                                                                                  | Result                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `pnpm format:check`                                                                                                      | All matched files use Prettier code style                                                          |
| `pnpm verify` (typecheck, lint, unit, architecture, `openspec validate --all --strict`, `openapi:check`, `skills:check`) | exit 0; unit 49 files, 906 tests passed; architecture 3 passed; specifications 13 passed, 0 failed |
| `pnpm test:coverage`                                                                                                     | 906 passed; statements 93.31%, branches 90.74%, functions 90.9%, lines 94.29%                      |
| `pnpm build`                                                                                                             | exit 0                                                                                             |
| `pnpm test:integration`                                                                                                  | 22 files, 409 tests passed                                                                         |
| `pnpm test:container`                                                                                                    | Not applicable: no migration, Docker or runtime delivery change                                    |

The S2-08 review fixes were verified on 2026-12-03 with Node 22.23.5 and pnpm 12.5.1.

| Command                              | Result                                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| Focused service and repository tests | Red: 3 expected failures. Green: 5 passed.                                                   |
| `pnpm format:check`                  | All matched files use Prettier code style                                                    |
| `pnpm verify`                        | 909 unit tests, 3 architecture tests and 14 strict OpenSpec validations passed               |
| `pnpm test:coverage`                 | 909 passed, statements 93.31%, branches 90.77%, functions 90.9%, lines 94.29%                |
| `pnpm build`                         | Exit 0                                                                                       |
| `pnpm test:integration`              | 22 files, 409 tests passed after updating the failure fixture to target the list transaction |
| `pnpm openapi:check`                 | Exit 0                                                                                       |

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-02-add-order-tracking/proposal.md)
- [Design, decisions D1–D4 and P1–P7, and query plans](../../openspec/changes/archive/2026-12-02-add-order-tracking/design.md)
- [Spec delta: order-tracking](../../openspec/changes/archive/2026-12-02-add-order-tracking/specs/order-tracking/spec.md)
- [Spec delta: order-draft](../../openspec/changes/archive/2026-12-02-add-order-tracking/specs/order-draft/spec.md)
- [Tasks](../../openspec/changes/archive/2026-12-02-add-order-tracking/tasks.md)
- [ADR-0017](../adr/0017-order-read-visibility.md)
- [Review follow-up](../../openspec/changes/archive/2026-12-03-tighten-order-tracking/proposal.md)

## Usage

`GET /api/v1/orders?customer=C0007&status=SENT&page=1` with a session; MANAGER and FINANCE may add `seller=Juliana%20Freitas`. `GET /api/v1/orders/{id}` reads one order.

## Implementation notes

- Measured with 10,000 synthetic orders: the MANAGER page query took 9.7 ms and the SELLER one 8.0 ms, below the 50 ms threshold, so no index was added.
- The page and the count share a repeatable-read snapshot for each response.
- `PUT` answers 403 where `GET` answers 404 (ADR-0017).
- History uses the current seller code of the user who made the change. MANAGER and FINANCE changes show only the role when the user has no seller code.
- The credit position uses the current stored limit and unpaid receivables. It does not account for in-flight orders.
