## Context

The ERP and synchronized receivables are already used to calculate credit in different parts of the order workflow. Submission, detail, the queue and finance approval must agree on the arithmetic while retaining their specified sources of truth. Existing retry and order history rules protect against duplicate delivery.

## Goals / Non-Goals

- Share in-transit aggregation and credit arithmetic, and enforce the approval ceiling inside the transaction.
- Add a seller return flow using existing delivery reconciliation and existing audit history.
- Preserve stable order identity, eligibility checks, domain boundaries and role permissions. Creator reassignment, a board role and changes to ERP idempotency are out of scope.

## Decisions

- **D-A:** Detail uses a five-second ERP deadline for DRAFT, CREDIT_BLOCKED, AWAITING_FINANCE and REJECTED when credit is visible and delivery is configured. It falls back to synchronized data on ERP failure. The credit calculation excludes the current order and avoids double counting orders represented by titles in the selected source.
- **D-B:** A current seller can return a transferred customer's failed or stalled order without changing its creator. The draft releases in-transit credit and remains uneditable by either seller under the existing edit rules.
- **D-C:** Reject obvious over-ceiling approvals using the synchronized queue position before contacting the ERP. Using live eligibility and titles, recheck the ceiling after locking the order and customer and querying the in-transit sum in a separate statement so committed sibling orders are visible. Capture the latest forwarding event ID with the approval snapshot and compare it again after locking the order. Event IDs distinguish new forwardings even when timestamps coincide.
- **D-D:** Use integer cents and express excess relative to a positive whole credit limit in basis points rounded up. Exact ceiling enforcement first requires a positive limit, then compares excess multiplied by five to that limit. A non-positive limit has no percentage and fails even when the calculated excess is zero.
- **D-E:** Apply deltas to the four order and approval capabilities without overlapping customer, database or AI changes.
- **D-F:** Allow a current portfolio seller to request recovery regardless of the customer's current eligibility. After a successful empty search by reference, require the same status and update timestamp under the order lock, and recheck the portfolio. The stale SENDING recovery writes the intermediate SEND_ERROR history before DRAFT so a later submission searches the ERP before posting.

## Risks / Trade-offs

- The order detail reads the ERP at most once per customer per minute (RN-15): it keeps the last live read of a customer, success or failure, for 60 seconds, and within that minute a kept failure answers with synchronized data without asking the ERP again. Submission, retry and approval never use that memory and always read the ERP. An ERP 429 falls back to synchronized data like other classified read failures.
- The synchronized pre-check may reject an order that a live calculation would permit.
- After a recovery and an edit, reusing the existing ERP idempotency key can cause a conflict when the ERP already associated the key with different content.
- ERP absence alone is insufficient during the existing delivery wait windows. Status and timestamp fencing also prevent a competing claim from being overwritten.

## Migration Plan

Deploy the backend before the web consumer. Existing schema and order history support the change, so deployment requires no database migration. Reverting the application removes the new actions while preserving already recorded status changes.
