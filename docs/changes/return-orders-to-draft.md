---
change_id: return-orders-to-draft
date: 2026-12-08
status: in-progress
owners: [Alam Guilherme Tavares Menezes]
tags: [orders, credit, finance, erp]
related_adrs: [ADR-0033]
openspec_change: openspec/changes/return-orders-to-draft/
---

# Return orders to draft and enforce the approval ceiling

## Objective

Let sellers recover blocked, rejected and failed orders safely, show order credit on the same basis as submission, and enforce the 20% approval ceiling on the server.

## Change made

- Share the credit position calculation and in-transit aggregation across order submission, detail and financial decisions. Read covered unpaid titles and exclude billed orders using the appropriate ERP or synchronized source.
- Add a return route with role and portfolio authorization, ERP reconciliation for failed delivery, and a transaction that fences the order by status and timestamp.
- Publish the queue's credit limit and basis-point figures and validate approval with a synchronized pre-check and a live, locked credit decision. Match the forwarding event ID recorded with the approval snapshot under the order lock so a superseded decision cannot send a newly forwarded revision.

## Resulting behavior

- The owning seller can return a CREDIT_BLOCKED or REJECTED order without ERP delivery enabled. The history records the transition, seller and server time.
- The current seller can recover a SEND_ERROR or stale SENDING order after a successful search confirms the ERP does not hold it. An inconclusive search, an existing ERP order or a concurrent transition blocks the return.
- Order detail shows the credit source. A failed live read falls back to synchronized data, while sellers outside the current portfolio receive no credit data.
- The portal permits approval at exactly 20% over a positive customer credit limit and refuses higher excess or a non-positive limit, even when the calculated excess is zero. The order remains waiting for finance and can still be rejected.

## Impact

- The backend publishes an additive route and response fields. Deploy it before the separate S3-12 web consumer.
- The change uses existing tables and status history. Application rollback withdraws the new behavior while retaining recorded history and current order states.
- Detail reads share the ERP rate limit, at most one live read per customer per minute; submission, retry and approval always read the ERP. Failure logs use the order identifier and failure classification.

## Validations executed

| Command                                                                                                                                                                                                                                                                   | Observed result                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                                                                                                                                                                                                                          | Exit 0 with Node.js 22.23.5 and pnpm 12.5.1.                                                                                 |
| `pnpm exec vitest run src/shared/credit/credit.test.ts src/modules/orders/orders.service.test.ts src/modules/orders/orders.router.test.ts src/modules/orders/orders.openapi.test.ts`                                                                                      | 4 files, 344 tests passed at the TDD checkpoint. Five more unit cases later passed in the full gate.                         |
| `pnpm exec vitest run --config vitest.integration.config.ts src/modules/orders/orders-return.integration.test.ts src/modules/orders/orders-approval.integration.test.ts src/modules/orders/orders.integration.test.ts src/modules/orders/orders-send.integration.test.ts` | 4 files, 288 tests passed.                                                                                                   |
| `pnpm exec vitest run --config vitest.integration.config.ts src/app/orders-access.integration.test.ts src/modules/orders/orders-approval.integration.test.ts`                                                                                                             | 2 files, 170 tests passed after the scope-approved app-level fixture updates.                                                |
| `pnpm openapi:generate`                                                                                                                                                                                                                                                   | Exit 0.                                                                                                                      |
| `pnpm format:check`                                                                                                                                                                                                                                                       | All matched files use Prettier code style.                                                                                   |
| `pnpm verify`                                                                                                                                                                                                                                                             | 1,708 unit tests, 3 architecture tests, 24 strict OpenSpec items passed. Typecheck, lint, OpenAPI and skill checks exited 0. |
| `pnpm test:coverage`                                                                                                                                                                                                                                                      | Exit 0; statements 91.31%, branches 87.80%, functions 90.44%, lines 92.67%.                                                  |
| `pnpm test:integration`                                                                                                                                                                                                                                                   | Exit 0; 37 files, 934 tests passed against the test database and faked external services.                                    |
| `pnpm build`                                                                                                                                                                                                                                                              | Exit 0; typecheck and production compilation completed.                                                                      |
| `git diff --check`                                                                                                                                                                                                                                                        | Exit 0.                                                                                                                      |

Container smoke verification is outside the planned scope. The runtime container, migrations and ERP sender are unchanged.

## Related artifacts

- [Proposal](../../openspec/changes/return-orders-to-draft/proposal.md)
- [Design](../../openspec/changes/return-orders-to-draft/design.md)
- [Tasks and TDD evidence](../../openspec/changes/return-orders-to-draft/tasks.md)
- [Specifications](../../openspec/changes/return-orders-to-draft/specs/)
- [ADR-0033](../adr/0033-approval-ceiling-and-return-to-draft.md) records the new authorization, credit and ERP reconciliation invariants.

## Usage

- A seller requests `POST /api/v1/orders/{id}/back-to-draft` with an absent or empty JSON body.
- Consumers read `canReturnToDraft` and `credit.source` from order detail and `creditLimitCents`, `exceedsBasisPoints` and `withinApprovalCeiling` from the finance queue.

## Implementation notes

- A transferred order that returns to draft retains its creator and releases its reservation. Existing ownership rules leave that draft uneditable by either seller.
- The synchronized pre-check can refuse a request that would pass on the live ERP figures.
- A recovered order retains its ERP idempotency key. Resubmitting it after editing can still yield an ERP key conflict.
- Item writes, draft creation and document fills answer the credit with the same synchronized reading as the detail: titles since the receivables coverage and orders in transit, without reading the ERP.
- The order detail reads the ERP at most once per customer per minute (RN-15): it keeps the last live read of a customer, success or failure, for 60 seconds, and within that minute a kept failure answers with synchronized data without asking the ERP again. Submission, retry and approval never use that memory and always read the ERP. An ERP 429 falls back to synchronized data like other classified read failures.
- The OpenSpec change stays active through the pull request.
