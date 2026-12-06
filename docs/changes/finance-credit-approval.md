---
change_id: finance-credit-approval
date: 2026-12-05
status: shipped
owners: [Bruno Rodrigues]
tags: [orders, credit, authorization, erp, security]
related_adrs: [ADR-0022, ADR-0017, ADR-0019, ADR-0021]
openspec_change: openspec/changes/archive/2026-12-05-finance-credit-approval/
---

# S2-07 forward a credit-blocked order to finance, then approve or reject it

## Objective

Let a seller ask finance to approve an order blocked by the credit limit, and let FINANCE or MANAGER approve or reject it in the portal, with every step recorded (RN-03, RN-12).

## Change made

- Four routes in the `orders` module, with their use cases and persistence in `orders-approval.*`.
- Approval records `APPROVED` and `SENDING` in one transaction and delivers through the S2-05 sender. Submission and approval share the seller and customer row locks.
- The internal approved send (`sendApprovedOrder`), its `APPROVED` claim and the `order-not-approved` problem are removed; the claim of the delivery repository is now only the retry's.
- The finance queue and the submission share the definition of the orders in transit and count only the unpaid titles issued since the receivables coverage start.
- No migration and no new environment variable.

## Resulting behavior

- `POST /api/v1/orders/{id}/forward` (owning SELLER, `{ justification }` of 10 to 500 characters): `200 {"status":"AWAITING_FINANCE"}`; any status but `CREDIT_BLOCKED` gets `409 order-not-forwardable`.
- `GET /api/v1/finance-queue` (FINANCE, MANAGER): `{ orders: [{ id, customer: {code, companyName}, seller, totalCents, availableCents, exceedsCents, justification, forwardedAt }] }`, oldest first. `availableCents` may be negative.
- `POST /api/v1/orders/{id}/approve` (FINANCE, MANAGER, optional `{ authorizedBy }` up to 120 characters): `200 {"status":"SENT",erpOrderNumber,valuesChanged}`. A customer blocked, inactive, overdue, missing or transferred gets `409 customer-not-eligible` with `reasons` (`CUSTOMER_TRANSFERRED` alone) and keeps waiting. Other statuses get `409 order-not-awaiting-finance`, or `409 order-being-sent`. The delivery answers `422 order-refused-by-erp` or `503 order-send-failed` as a submission does.
- `POST /api/v1/orders/{id}/reject` (FINANCE, MANAGER, `{ reason }` of 10 to 500 characters): `200 {"status":"REJECTED"}`. The seller reads the reason in the order history.
- Nobody approves an order they created. SELLER and ADMIN get 403 on the finance routes.
- With `ERP_ORDER_WRITES=off`, approval answers 503; forward, queue and reject work.

## Impact

- **S2-25 (web):** consumes the four routes. The history identifies the approver by role (`FINANCE` or `MANAGER`), not by name: the task example "Aprovado por Sérgio" is not delivered.
- **S2-05:** the internal operation it left for this task is gone. No HTTP route changes its answers; the 429 descriptions of submit and retry now mention approvals, and the 415 message of the delivery routes now reads "The request body must use application/json.".
- **Risks accepted (ADR-0022):** the sent total can differ from the one finance saw; a failed send after approval is retried only by the owning seller, without a limit check; a product the ERP refuses returns the order to `DRAFT` and spends the approval.
- **Database:** no migration; texts are history notes.
- **Security:** roles enforced on the server, no amount read from the request, approval shares the per-user limit of 10 per minute, texts are not logged.

## Validations executed

Run on 2026-12-05 with Node 22 and pnpm 12.5.1, on the uncommitted working tree over `7aa2958`.

- `pnpm install`: `Already up to date`.
- `pnpm format:check`: passed.
- `VITEST_MAX_WORKERS=2 pnpm verify` (typecheck, lint, tests, architecture, `openspec validate --all --strict`, OpenAPI and skills checks): passed; `Test Files 65 passed`, `Tests 1438 passed`; specifications `20 passed, 0 failed`.
- `VITEST_MAX_WORKERS=2 pnpm test:coverage`: `Tests 1438 passed`; all files 92.77% statements, 89.93% branches, 91.16% functions, 94.16% lines.
- `pnpm test:integration` (PostgreSQL with Testcontainers): `Test Files 33 passed`, `Tests 744 passed`.
- `pnpm build`: passed.
- `openspec validate finance-credit-approval --strict`: valid.
- `pnpm test:container`: not run; runtime delivery, migrations, health checks and Docker files did not change.
- No test calls the real ERP: it is faked at `fetch`.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-05-finance-credit-approval/proposal.md)
- [Specifications](../../openspec/changes/archive/2026-12-05-finance-credit-approval/specs/)
- [Design](../../openspec/changes/archive/2026-12-05-finance-credit-approval/design.md)
- [Tasks](../../openspec/changes/archive/2026-12-05-finance-credit-approval/tasks.md)
- [ADR-0022](../adr/0022-financial-approval-of-credit-blocked-orders.md)

## Usage

The seller forwards a blocked order with a justification; FINANCE or MANAGER reads the queue and approves or rejects. Sending still needs `ERP_ORDER_WRITES=on`, which creates real ERP orders.

## Implementation notes

- The statement of the S2-05 change summary that S2-07 calls `sendApprovedOrder`, and its `order-not-approved` behavior, are replaced by this change.
- The privacy test of forward, approval and rejection passed on its first run: it guards against regression and was not a Red.
- Pull request 37 (S2-06.2) edits the same files; whichever merges second must rebase and keep `isOwner`.
