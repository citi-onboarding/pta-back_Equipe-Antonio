## Why

Contract renewal deadlines and orders that have stayed in the finance queue can be missed during daily work. A role-scoped notices feed gives the portal and the mobile app a common read for these items (S3-09).

## What Changes

- Apply a 60-day notice window to contracts with a monthly minimum above R$ 50,000.00. Use the configured window for the remaining contracts.
- Add a read-only notices endpoint with contract deadlines and finance queue waits, ordered by reference date.
- Limit seller notices to the current customer portfolio and finance notices to the roles that can review the orders.
- Keep delivery channels, read markers, migrations, and portal or mobile screens outside this change.

## Capabilities

### New Capabilities

- `operational-notices`: Read contract and finance queue notices with role-specific visibility and links.

### Modified Capabilities

- `contract-deadlines`: Use each contract's effective warning window to classify its existing renewal notice deadline.

## Impact

- Adds a documented authenticated API operation and changes when the existing contract list shows a warning.
- Reuses existing contract, customer, order, and status history data. No migration or ERP traffic is required.
- Exposes contract notice data to the current seller only. Storage and response errors use existing safe problem and logging conventions.
