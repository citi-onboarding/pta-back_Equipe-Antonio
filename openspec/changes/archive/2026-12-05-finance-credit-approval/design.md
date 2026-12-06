## Context

See proposal.md - Why. A limit-only block already stores `CREDIT_BLOCKED` (ADR-0019), the eight statuses exist, `order_status_changes.note` is a nullable text, and the delivery to the ERP is one sender with one conditional claim (ADR-0021). The delivery change left an internal `sendApprovedOrder(id, userId)` that claims a committed `APPROVED` order; nothing calls it yet. The ERP has no test environment and a shared rate limit.

## Goals / Non-Goals

**Goals:** add the approval workflow inside the `orders` module; keep a single path to the ERP; make a second send or an unrecorded decision impossible.

**Non-Goals:** a migration, a new environment variable, any change to the ERP client, sender classification or `ERP_ORDER_WRITES`.

## Decisions

- **D1 - Recheck at approval only.** Forwarding reads nothing from the ERP. Approval rereads the customer and titles, as a retry does (D68), and refuses a blocked, inactive, overdue or missing customer. The limit is not rechecked: exceeding it is what is approved. Rejected: checking at forward too, which spends the shared ERP quota on a decision that is checked again anyway.
- **D2 - A transferred customer blocks the approval**, because after a failed send only the owner can retry. The order stays `AWAITING_FINANCE` and can be rejected.
- **D3 - The ERP price prevails**, as in every delivery; the answer carries `valuesChanged`. Rejected: price confirmation by finance.
- **D4 - Approval and claim are one transaction.** `AWAITING_FINANCE -> APPROVED -> SENDING` commits with both history rows, then the existing delivery runs with that instant as its claim fence. `sendApprovedOrder`, the `approved` claim source and `order-not-approved` are removed. Rejected: committing `APPROVED` and then claiming, which can strand an order that no route can send.
- **D5 - Queue figures are computed on read from local data**: limit minus unpaid receivables minus other orders in transit (ADR-0019). Figures of all queued customers are read together in one repeatable-read transaction. Rejected: storing the figures at the block, or reading the ERP per order.
- **D6 - No user names.** History identifies MANAGER and FINANCE by role (ADR-0017) and stores the user id. The task example "Aprovado por Sérgio" is not delivered.
- **D7 - The reject reason has the same 10 to 500 characters as the justification.**
- **Concurrency of the approval transaction**, mirroring the submission commit and in the same lock order: order row `FOR NO KEY UPDATE`; status still `AWAITING_FINANCE`; creator row `FOR SHARE` with role `SELLER` and the checked seller code; customer row with that seller code `FOR NO KEY UPDATE`; update and two history rows. The customer lock queues the approval with submissions of the same customer, which sum orders in transit under it. A lost claim rereads the status to choose between `order-being-sent` and `order-not-awaiting-finance`.
- **Forward and reject** are one conditional update on the expected status plus its history row.
- **Structure**: new `orders-approval.service.ts` and `orders-approval.repository.ts`, composed inside the orders service and exposed through the same repository interface, as delivery does. The application builds the orders service once and mounts the orders router and `/api/v1/finance-queue`; approval receives the same limiter instance as submission and retry. The role check runs as middleware before validation.
- **Authorization in depth**: besides the role, approval refuses the creator of the order.
- No other module is imported and no contract of an existing route changes.

## Risks / Trade-offs

- [The sent total can be higher than the one finance saw (D3)] -> `valuesChanged` and the history note.
- [A product deactivated meanwhile is refused by the ERP] -> the order returns to `DRAFT`; the approval is spent and the seller submits and forwards again.
- [A send fails after approval] -> `SEND_ERROR`, which only the owning seller retries, without a limit check.
- [A title turns overdue between the recheck and the post] -> not seen, accepted as in submission.
- [Queue figures are up to 1 hour old and are today's, not those of the block] -> accepted (D5).
- [Justification and reason are free text visible to everyone who can read the order, including a former seller who created it] -> accepted by the task design; recorded in the ADR.
- [Approval spends the shared ERP quota] -> shared per-user limiter; no ERP call elsewhere.

## Migration Plan

No migration and no configuration. Rollback is reverting the code; orders left in `AWAITING_FINANCE` or `REJECTED` stay readable.
