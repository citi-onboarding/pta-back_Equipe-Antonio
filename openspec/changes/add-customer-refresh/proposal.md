## Why

The synchronization runs every 30 minutes, and before closing an order a seller needs to be sure of the customer's available credit (US-003, task S3-13).

## What Changes

- New `POST /api/v1/customers/{code}/refresh` (SELLER in portfolio, MANAGER, FINANCE): reads one customer and its receivables from the ERP, stores them with the synchronization writers and answers the recalculated record with `refreshedAt`.
- At most one refresh per customer every 2 minutes, durable across instances (429); read every complete title page within the shared 15-second ERP deadline (RN-15, ADR-0039).
- 503 with the stored record when the ERP cannot be used; an ERP 429 records its wait as the sync cooldown (at most 5 minutes).
- The record read gains `dataAsOf`.
- A refresh holds the synchronization turn, so a round triggered meanwhile reports `already_running`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `customer-lookup`: refresh on demand and `dataAsOf` in the record.
- `erp-sync`: the write turn is shared with the customer refresh.

## Impact

- **Business:** the seller sees the current limit before closing an order (RN-01). The web button is a separate change in the portal repository.
- **API:** one new route; additive `dataAsOf` field; two problem types (`customer-refresh-too-soon`, `customer-refresh-unavailable`).
- **Database:** additive migration creating `customer_refreshes`.
- **Security:** the ERP key stays on the server (RN-14); sellers get 404 outside their portfolio (RN-08); repeated clicks cannot burn the ERP quota; no ERP body or personal data in logs.
- **Observability:** `CUSTOMER_REFRESH_ERP_FAILED` warnings.
- **Documentation:** ERP contract, sync operations, a new ADR and the change summary.

## Out of scope

Refreshing several customers; a manual full synchronization; writing sync status, checkpoints or run records other than the cooldown after an ERP 429; per-user or global limits; changing ERP client retries or page limits; changing the record read's 403 and `FORMER_SELLER` behavior; products; deleting data the ERP no longer lists; web and mobile.
