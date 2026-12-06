---
change_id: send-orders-to-erp
date: 2026-12-04
status: done
owners: [Bruno Rodrigues, Antonio]
tags: [orders, erp, idempotency, security]
related_adrs: [ADR-0021, ADR-0003, ADR-0012, ADR-0019]
openspec_change: openspec/changes/archive/2026-12-04-send-orders-to-erp/
---

# S2-05 send orders to the ERP without duplicating them

## Objective

Create the ERP order of a submitted portal order at most once, even with double clicks, reloads, timeouts, crashes or retries (RN-07), and end every send in an explicit state.

## Change made

- The shared ERP client creates an order with a single, never repeated request and finds orders by `referenciaPortal` by reading every page. The paging checks are shared with the receivable reads of S2-04.
- A sender delivers a `SENDING` order: it searches the ERP before posting when the history has any line into `SEND_ERROR` (review item 35.2, 2026-12-06; it was "entered `SENDING` more than once", which also searched after refusals), checks the ERP after an uncertain answer and stores the outcome. Every search starts from the first entry into `SENDING` less 10 minutes (review item 35.1).
- A delivery repository claims orders with conditional updates and fences refusals and failures to the claim that is still current.
- Submit, retry and the approved send of S2-07 share one delivery path. The application composes the real sender only with `ERP_ORDER_WRITES=on` (default `off`), which requires `ERP_API_URL`, `ERP_API_KEY` and `ORDER_PRICE_QUOTE_SECRET`; every start logs whether the writes are on.
- `503` is treated as uncertain. This departs from the task text ("429/503 → SEND_ERROR") after the ERP probe showed an order created by a request answered `503`; the decision was taken by the task owner on 2026-12-04 and accepted by Antonio, the manager, on 2026-12-05.

## Resulting behavior

- An accepted order is `SENT` with the ERP number: `200 {"status":"SENT","erpOrderNumber":n}`.
- A `422` of the ERP returns the order to `DRAFT` with a Portuguese reason: `422 order-refused-by-erp` with `productCodes`.
- `429`, `401`, `400`, `409`, or an uncertain answer whose order is not found, leave `SEND_ERROR`: `503 order-send-failed`.
- A second click gets `409 order-being-sent`; only one request reaches the ERP.
- `POST /api/v1/orders/{id}/retry` resends a `SEND_ERROR` order 30 seconds after the failure, or one stuck in `SENDING` for more than 2 minutes, with the same key and content. Before that wait it answers `409 order-being-sent` with the detail `Aguarde alguns segundos para tentar de novo.` and `Retry-After` in whole seconds (review item 35.3), without calling the ERP. It searches the ERP by the reference first; only when the ERP holds no such order does it read the customer and its titles again: a blocked, inactive, overdue or missing customer gets `409 customer-not-eligible` with `reasons` and another seller's customer gets `403`, and the order stays as it was. An order the ERP already holds is adopted even if the customer changed since. The limit and prices are not checked again. Other states get `409 order-not-retryable`. A takeover writes its synthetic `SENDING → SEND_ERROR` line with a system note.
- When the ERP applies other prices or total, the order holds the ERP values, the history says so in Portuguese and the 200 carries `valuesChanged: true`.
- `GET /api/v1/orders/{id}` carries `erpOrderNumber`, null until the order is sent.
- The approved send answers `409 order-not-approved` for an order that is not APPROVED. Superseded by S2-07 ([ADR-0022](../adr/0022-financial-approval-of-credit-blocked-orders.md)): the approved send and this problem were removed; approval delivers through the shared path.
- An ERP acceptance of an order the portal already returned to `DRAFT` writes nothing and logs `ORDER_ERP_ACCEPTED_UNTRACKED` with the ERP number.

## Impact

- **Breaking for S2-06:** the `202 {"status":"SENDING"}` is gone; the answer is the final outcome, with `valuesChanged`, the new `409` and `422` types, the retry route and its 30-second wait. A request can take 50 to 65 seconds, so the web client needs 90 seconds on these two calls.
- **S2-07:** calls `sendApprovedOrder(id, initiatingUserId)` after authorizing the approver. Superseded by S2-07 ([ADR-0022](../adr/0022-financial-approval-of-credit-blocked-orders.md)): `sendApprovedOrder` was removed; approval records `APPROVED` and `SENDING` in one transaction and then calls the shared `deliver`.
- **Deployment:** merging turns no ERP write on. Real writes start only where someone sets `ERP_ORDER_WRITES=on`; there is no test ERP, so every order created there is real and cannot be deleted through the API.
- **Database:** no migration. **Environment:** new `ERP_ORDER_WRITES` (`off` or `on`, default `off`).
- **Security:** retry is limited to the owning seller with the customer still in the portfolio and shares the 10-per-minute limit. Logs carry fixed codes, the order id, the failure kind and the HTTP status.
- **Risks:** the search reads from the end only while the pages read stay in order, and otherwise lists every ERP order, so retries stop posting if that no longer fits in 15 seconds, and each retry spends up to 4 customer and title reads plus one read per listing page from the team quota shared with the synchronization (20 reads per minute per key, measured from the `ratelimit-limit` header on 2026-11-30; not published in the Swagger). The ERP created no receivable for the probe orders, so portal orders stay discounted from the limit. The ERP cold start was not measured.

## Validations executed

Run on 2026-12-04 with Node 22 and pnpm 12.5.1, on the base `origin/feat/s2-04-credito-no-envio-pr` (`4aa7692`).

| Command                                                                                                                  | Result                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`                                                                                                      | `All matched files use Prettier code style!`                                                                                                    |
| `pnpm verify` (typecheck, lint, unit, architecture, `openspec validate --all --strict`, `openapi:check`, `skills:check`) | exit 0; unit `Test Files 55 passed (55)`, `Tests 1232 passed (1232)`; architecture `Tests 3 passed (3)`; OpenSpec `Totals: 16 passed, 0 failed` |
| `pnpm test:coverage`                                                                                                     | `Tests 1232 passed (1232)`; statements 93.86%, branches 91.48%, functions 92.17%, lines 95%                                                     |
| `pnpm build`                                                                                                             | exit 0                                                                                                                                          |
| `pnpm test:integration`                                                                                                  | `Test Files 25 passed (25)`, `Tests 567 passed (567)`                                                                                           |
| Send and delivery suites, three consecutive runs                                                                         | `Tests 71 passed (71)` in each                                                                                                                  |
| `openspec validate send-orders-to-erp --strict` (before archiving)                                                       | `Change 'send-orders-to-erp' is valid`                                                                                                          |
| `pnpm test:container`                                                                                                    | Not applicable: no change to the image, migrations, health checks or Docker files                                                               |

TDD was run in six Red-Green-Refactor cycles, plus the correction below. Some assertions already passed when written and guard against regression only: the five "no key, address or ERP body" cases of the send suite and three composition cases (the two unconfigured ones and the shared limit).

### Correction after the first gate 2 (2026-12-04)

The first review of `5fb1dc0` passed with non-blocking points, now addressed. When the sender threw, `SEND_ERROR` was still written by the S2-04 operation, which did not check the claim, so a superseded attempt could overwrite a newer one, against the "superseded attempt" requirement of `order-delivery`. That path now uses the fenced write and the unfenced operation is gone; no specification changed.

- Red: `orders.service.test.ts` `2 failed | 123 passed`; `orders-send.integration.test.ts` `1 failed | 40 passed` (`expected { status: 'SEND_ERROR' } to deeply equal { status: 'SENDING' }`).
- Green: orders and architecture units `296 passed`; orders and app composition integration `212 passed`. No refactor was needed.
- Also: `429`, `401` and `400` are now proven end to end, two sender assertions name the error, and the 2-minute rule is written once.

The table above holds the run after this correction.

### Correction after the review (2026-12-05)

The review of PR #35 (decisions D64 to D71) was applied after merging `develop` (`b5ecefe`, with S2-04, S2-15, S2-20 and S2-11) into the branch. Each item started with a failing `test:` commit: D64 the `ERP_ORDER_WRITES` switch; D65 the 30-second wait before a retry from `SEND_ERROR`; D68 the customer read again on a retry; D67 `valuesChanged` and 8.2 `erpOrderNumber` in the detail; 8.4 to 8.7 and the reviewer additions. A probe of two simultaneous posts with the same key in the team ERP created a single order (70031); see `docs/erp-api-contract.md`.

| Command                 | Result                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`     | `All matched files use Prettier code style!`                                                                                  |
| `pnpm verify`           | exit 0; unit `Test Files 65 passed (65)`, `Tests 1393 passed (1393)`; architecture `Tests 3 passed (3)`; OpenSpec `18 passed` |
| `pnpm test:coverage`    | `Tests 1393 passed (1393)`; statements 94.56%, branches 91.95%, functions 93.42%, lines 95.64%                                |
| `pnpm build`            | exit 0                                                                                                                        |
| `pnpm test:integration` | `Test Files 32 passed (32)`, `Tests 638 passed (638)`                                                                         |
| `pnpm test:container`   | `Production container smoke test passed.`                                                                                     |

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/proposal.md), [design](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/design.md), [tasks](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/tasks.md)
- Specifications: [order delivery](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/specs/order-delivery/spec.md), [order submission](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/specs/order-submission/spec.md), [order tracking](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/specs/order-tracking/spec.md)
- [ADR-0021](../adr/0021-erp-order-write-boundary.md)
- [ERP contract and probe results](../erp-api-contract.md)

## Usage

Set `ERP_API_URL`, `ERP_API_KEY`, `ORDER_PRICE_QUOTE_SECRET` and, only by a decision to create real ERP orders, `ERP_ORDER_WRITES=on`. A seller submits with `POST /api/v1/orders/{id}/submit` and resends with `POST /api/v1/orders/{id}/retry`.

## Implementation notes

- The probe of 2026-12-04 left orders 70028 and 70029, and the probe of 2026-12-05 left order 70031 (all customer `C0010`), in the team ERP.
- The S2-04 base merged into `develop`; the review merged `develop` into the branch instead of rebasing it.
