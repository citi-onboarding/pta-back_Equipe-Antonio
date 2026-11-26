## Why

S1-05 gives the portal a local copy of ERP customers, products and receivables. Sales workflows can read previously synchronized data during an ERP outage, while the backend controls the use of the team key.

## What Changes

- Synchronize published records hourly, with incremental reads, idempotent writes and durable progress per resource.
- Expose the last successful synchronization to signed-in users and allow the scheduler or an administrator to start a bounded run. Provide a local command for operators.
- Record each seller reassignment of a synchronized customer, so that a former seller's period with the customer is preserved (client decision of 2026-11-25, which changes PRD rule RN-08). Which records each seller can see is outside this change.
- Read every customer on each round, without the incremental filter, so seller reassignments are detected even if the ERP keeps the modification time.
- **Deferred decision (S1-05, Sérgio):** Before using these data to calculate available credit, confirm whether unpaid installments issued before 2026-10-01 count and, if so, identify an authoritative source. This delivery copies the receivables the ERP exposes. Credit calculation, historical backfill and the S1-13 run history are outside its scope.

## Capabilities

### New Capabilities

- `erp-sync` — maintain a resumable local copy of ERP data and report its freshness.

### Modified Capabilities

## Impact

Add PostgreSQL tables for the three resources and their progress. Add two routes under `/api/v1/erp-sync`, update the generated OpenAPI document and document local and scheduled invocation. Keep credentials in the server environment and logs limited to operational metadata. Add the `customer_seller_changes` table (migration `20261126000800_add_customer_seller_changes`) and drop its unique key (migration `20261126000900_drop_customer_seller_change_unique_key`). The hourly scheduler is provisioned separately. See the [ERP listing contract](../../../docs/erp-api-contract.md).
