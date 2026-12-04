## Why

The portal needs to check current ERP credit and eligibility when a seller submits an order. Without that check, a draft assembled with older financial data or prices can reach the ERP after the customer ceases to qualify or before the seller sees a new price.

## What Changes

- Add seller submission of an owned draft, subject to current portfolio, customer status and outstanding receivables.
- Recalculate the order total using synchronized ERP list prices. Present changed prices and require acknowledgement of the displayed quote.
- Record credit blocks and eligible handoffs in the existing order history. Pass the committed order to the S2-05 sender.
- Publish the API responses and quote header for S2-06. Record blocking reasons for the S2-07 approval flow.

## Capabilities

### New Capabilities

- `order-submission`: Live checks, price confirmation, audit history and sender handoff for an owned draft.

### Modified Capabilities

None.

## Impact

- API: adds `POST /api/v1/orders/{id}/submit` and its generated OpenAPI contract.
- Database: reuses S2-02 order tables and states. There is no migration.
- Security: the portal enforces ownership, current seller assignment and server-owned prices. Missing or incomplete ERP data prevents submission. Logs exclude credentials, titles and ERP payloads.
- Documentation: records the submit-time repricing boundary and contracts for S2-05, S2-06 and S2-07.
- Scope: ERP order creation, deduplication and recovery belong to S2-05. Financial approval belongs to S2-07, and UI belongs to S2-06.
