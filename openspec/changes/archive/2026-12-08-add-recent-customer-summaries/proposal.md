## Why

Users opening customer lookup need a list of customers with recent order activity before they type a search. Both lists need to show when a customer has an overdue receivable, subject to the caller's current portfolio access.

## What Changes

- Add `GET /api/v1/customers/recent` for sellers, managers, and finance. It returns up to five customers ranked by latest qualifying activity. A seller sees only the current portfolio.
- Add the required `hasOverdue` boolean to search and recent summaries. Former sellers who retain search visibility receive `false` to withhold credit information.
- Keep search matching, ordering, input validation, and result limits. Customer refresh, changes to the customer record, and portal UI work are outside this change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `customer-lookup`: add the recent list and define overdue disclosure for customer summaries.

## Impact

- API: document the new route and summary field in generated OpenAPI. Clients with exact search decoders need to accept the new field.
- Database: read existing local customer, order, and receivable data. No migration or index change is required.
- Security: enforce current portfolio access for recent customers and overdue data at the database boundary. Search retains the former-seller visibility from S2-21.
- Observability: report failures using generic Problem Details and redacted logs. No new telemetry is required.
- Documentation: record the activity and disclosure decisions in an ADR and link the verification evidence in the change summary and PR for S3-14.
