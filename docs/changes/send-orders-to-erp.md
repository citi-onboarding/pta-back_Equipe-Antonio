---
change_id: send-orders-to-erp
date: 2026-12-04
status: in-progress
owners: [Bruno Rodrigues]
tags: [orders, erp, idempotency, security]
related_adrs: [ADR-0021, ADR-0003, ADR-0012, ADR-0019]
openspec_change: openspec/changes/archive/2026-12-04-send-orders-to-erp/
---

# S2-05 send orders to the ERP without duplicating them

## Objective

Create the ERP order of a submitted portal order at most once, even with double clicks, reloads, timeouts, crashes or retries (RN-07), and end every send in an explicit state.

## Change made

- The shared ERP client creates an order with a single, never repeated request and finds orders by `referenciaPortal` by reading every page. The paging checks are shared with the receivable reads of S2-04.
- A sender delivers a `SENDING` order: it searches the ERP before posting when the order entered `SENDING` more than once, checks the ERP after an uncertain answer and stores the outcome.
- A delivery repository claims orders with conditional updates and fences refusals and failures to the claim that is still current.
- Submit, retry and the approved send of S2-07 share one delivery path. The application composes the real sender whenever `ERP_API_URL`, `ERP_API_KEY` and `ORDER_PRICE_QUOTE_SECRET` are set.
- `503` is treated as uncertain. This departs from the task text ("429/503 → SEND_ERROR") after the ERP probe showed an order created by a request answered `503`; the decision was taken by the task owner on 2026-12-04.

## Resulting behavior

- An accepted order is `SENT` with the ERP number: `200 {"status":"SENT","erpOrderNumber":n}`.
- A `422` of the ERP returns the order to `DRAFT` with a Portuguese reason: `422 order-refused-by-erp` with `productCodes`.
- `429`, `401`, `400`, `409`, or an uncertain answer whose order is not found, leave `SEND_ERROR`: `503 order-send-failed`.
- A second click gets `409 order-being-sent`; only one request reaches the ERP.
- `POST /api/v1/orders/{id}/retry` resends a `SEND_ERROR` order, or one stuck in `SENDING` for more than 2 minutes, with the same key and content and no new credit check. Other states get `409 order-not-retryable`.
- When the ERP applies other prices or total, the order holds the ERP values and the history says so in Portuguese.

## Impact

- **Breaking for S2-06:** the `202 {"status":"SENDING"}` is gone; the answer is the final outcome, with the new `409` and `422` types and the retry route. A request can take about 50 seconds.
- **S2-07:** calls `sendApprovedOrder(id, initiatingUserId)` after authorizing the approver.
- **Deployment:** wherever the three variables are already set, merging turns on **real ERP writes**. The server needs `ORDER_PRICE_QUOTE_SECRET`.
- **Database:** no migration. **Environment:** no new variable.
- **Security:** retry is limited to the owning seller with the customer still in the portfolio and shares the 10-per-minute limit. Logs carry fixed codes, the order id, the failure kind and the HTTP status.
- **Risks:** the search lists every ERP order, so retries stop posting if it no longer fits in 15 seconds. The ERP created no receivable for the probe orders, so portal orders stay discounted from the limit. The ERP cold start was not measured.

## Validations executed

Run on 2026-12-04 with Node 22 and pnpm 12.5.1, on the base `origin/feat/s2-04-credito-no-envio-pr` (`4aa7692`).

| Command                                                                                                                  | Result                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`                                                                                                      | `All matched files use Prettier code style!`                                                                                                    |
| `pnpm verify` (typecheck, lint, unit, architecture, `openspec validate --all --strict`, `openapi:check`, `skills:check`) | exit 0; unit `Test Files 55 passed (55)`, `Tests 1230 passed (1230)`; architecture `Tests 3 passed (3)`; OpenSpec `Totals: 16 passed, 0 failed` |
| `pnpm test:coverage`                                                                                                     | `Tests 1230 passed (1230)`; statements 93.85%, branches 91.48%, functions 92.15%, lines 94.99%                                                  |
| `pnpm build`                                                                                                             | exit 0                                                                                                                                          |
| `pnpm test:integration`                                                                                                  | `Test Files 25 passed (25)`, `Tests 563 passed (563)`                                                                                           |
| Send and delivery suites, three consecutive runs                                                                         | `Tests 67 passed (67)` in each                                                                                                                  |
| `openspec validate send-orders-to-erp --strict`                                                                          | `Change 'send-orders-to-erp' is valid`                                                                                                          |
| `pnpm test:container`                                                                                                    | Not applicable: no change to the image, migrations, health checks or Docker files                                                               |

TDD was run in six Red-Green-Refactor cycles. Some assertions already passed when written and guard against regression only: the five "no key, address or ERP body" cases of the send suite and three composition cases (the two unconfigured ones and the shared limit).

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/proposal.md), [design](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/design.md), [tasks](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/tasks.md)
- Specifications: [order delivery](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/specs/order-delivery/spec.md), [order submission](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/specs/order-submission/spec.md)
- [ADR-0021](../adr/0021-erp-order-write-boundary.md)
- [ERP contract and probe results](../erp-api-contract.md)

## Usage

Set `ERP_API_URL`, `ERP_API_KEY` and `ORDER_PRICE_QUOTE_SECRET`. A seller submits with `POST /api/v1/orders/{id}/submit` and resends with `POST /api/v1/orders/{id}/retry`.

## Implementation notes

- The probe of 2026-12-04 left orders 70028 and 70029 (customer `C0010`) in the team ERP.
- The branch is stacked on S2-04 (PR #27). After it merges, rebase with `git rebase --onto origin/develop 4aa7692 feat/s2-05-envio-erp` and retarget to `develop`.
