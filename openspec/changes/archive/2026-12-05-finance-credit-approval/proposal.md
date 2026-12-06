## Why

An order above the available credit is discussed by phone today and leaves no record. The portal already blocks it (`CREDIT_BLOCKED`), but nothing can happen to it afterwards: the seller cannot ask finance for it and finance cannot approve or reject it (RN-03, RN-12, task S2-07, F08).

## What Changes

- The owning seller forwards a `CREDIT_BLOCKED` order to finance with a justification; the order becomes `AWAITING_FINANCE`.
- FINANCE and MANAGER users list the waiting orders with customer, seller, total, available limit, excess and justification.
- FINANCE and MANAGER users approve a waiting order, optionally recording who authorized it; it is delivered to the ERP through the existing delivery. The customer's status, titles and portfolio are checked again; the credit limit and prices are not.
- FINANCE and MANAGER users reject a waiting order with a reason, which the seller reads in the order history.
- Every step is recorded in the order history with the user, the time and the text.
- **BREAKING (internal only)**: approval and the claim for sending become one transaction. The internal "deliver an approved order" operation, its `order-not-approved` problem and the `APPROVED` claim source are removed. No HTTP route exposed them.

Outcome: a credit exception is requested, decided and audited in the portal.

Non-goals: screens (S2-25), the notice of an order waiting more than one business day (F17), an approval ceiling, a board role or other approvers, user names in the history, retry by finance, returning a blocked or rejected order to `DRAFT`, rechecking the limit or confirming prices at approval, pagination, filters or notifications.

## Capabilities

### New Capabilities

- `credit-approval`: forwarding a credit-blocked order to finance, the finance queue, approval and rejection, with their authorization and audit rules.

### Modified Capabilities

- `order-delivery`: an order enters `SENDING` on approval, in the same transaction that approves it, instead of through a separate operation on a committed `APPROVED` order.

## Impact

- **Business:** the only way to send an order above the limit is a recorded decision by FINANCE or MANAGER.
- **API:** new `POST /api/v1/orders/{id}/forward`, `GET /api/v1/finance-queue`, `POST /api/v1/orders/{id}/approve` and `POST /api/v1/orders/{id}/reject`; two new problem types (`order-not-forwardable`, `order-not-awaiting-finance`); `openapi.json` regenerated. Consumed by the web (S2-25).
- **Database:** no migration. Texts go to `order_status_changes.note`.
- **Security:** high risk, it decides who can approve credit. Roles are enforced on the server, no one approves an own order, no amount is read from the request, a repeated approval cannot send twice, and approval shares the per-user submission limit.
- **Observability:** the justification, reason and authorizer are never logged.
- **Documentation:** change summary and a new ADR for the approval authority and its decisions.
- **Dependencies and configuration:** none new. With `ERP_ORDER_WRITES=off`, approval answers 503; forward, queue and reject work.
