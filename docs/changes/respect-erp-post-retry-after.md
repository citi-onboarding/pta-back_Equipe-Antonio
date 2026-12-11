---
change_id: respect-erp-post-retry-after
date: 2026-12-11
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [orders, erp, idempotency, database]
related_adrs: [ADR-0040]
openspec_change: openspec/changes/respect-erp-post-retry-after/
---

# S3-38-A3 honor the ERP POST wait on manual actions

## Objective

A `429` with a long `Retry-After` on the order `POST` let a manual retry post again after 30 seconds. The retry and the return to draft now wait for the advertised time, at most 24 hours (D1 of Antonio).

## Change made

- `createOrder` reports the full `Retry-After` of a `429` (seconds or HTTP date), without the read retries' five-minute cap.
- The sender stores the absolute deadline in the new nullable `orders.erp_retry_not_before` (migration `20261211090000_add_order_erp_retry_not_before`), in the fenced `SENDING → SEND_ERROR` write. Claims, refusals, `SENT` and returns clear it.
- `erpRetryNotBefore` caps the stored wait at 24 hours after the failure (`maxErpPostWaitMs`); a date past 9999 is still invalid, checked first.
- `failedDeliveryWaitMs` gives the later of 30 seconds and the deadline; the retry and return use cases share it. The conditional claim and the return's row lock repeat the condition.
- The OpenAPI descriptions of retry and return name the ERP wait.

## Resulting behavior

- `Retry-After: 3600` on a `429`: a retry or return 31 seconds later answers `409 order-being-sent` with `Retry-After: 3569`, makes no ERP call and changes nothing, on any API instance.
- One millisecond before the deadline the answer is `409` with `Retry-After: 1`; at the deadline the retry searches the ERP first, then posts once with the same key and body; the return still needs an empty search.
- No header, an invalid one, a date past 9999 or a `503` keep the 30-second wait.
- A valid `Retry-After` longer than 24 hours holds the order for 24 hours only.
- Past one minute left, the `409` detail is `Aguarde cerca de N minutos para tentar de novo.`

## Impact

Additive database column, applied before the code. The existing `409` type and header are unchanged; they last longer when the ERP asks. No change to permissions, logging or the ERP key. Related: `return-orders-to-draft` carries the same requirement text; archive `hide-foreign-portfolio-existence`, then `return-orders-to-draft`, then this change.

## Validations executed

Recorded in `tasks/S3-38/` and the PR body: Red and Green of the affected unit and integration files, then the repository gates.

## Related artifacts

- `openspec/changes/respect-erp-post-retry-after/` (proposal, design, tasks, `order-delivery` delta).
- [ADR-0040](../adr/0040-honor-erp-post-retry-after.md).

## Usage

Not applicable.

## Implementation notes

The deadline uses the service clock at the failure; instances compare with their own clocks and the database claim is the final guard.
