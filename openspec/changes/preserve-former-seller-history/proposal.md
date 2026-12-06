## Why

S2-21 preserves access to the receivables a seller served after a customer moves to a different portfolio. Weekly and monthly revenue credit every receivable, from the spreadsheet history or the ERP, to the seller who served the customer on its issue date.

## What Changes

- Let former sellers find customers they served and open a record limited to their own ERP receivables.
- **BREAKING** Add `access` and `titles` to the customer record. The six credit fields are null for former sellers. The record is published as one schema per access mode, discriminated by `access`.
- Attribute every revenue title, spreadsheet or ERP, by the Recife civil day of each transfer, in the week and in the month detail (S2-28). Customers without a recorded transfer keep the current seller, as in S2-22.
- Preserve the existing rules for overdue customers, order writes, and other customer consumers. Web and mobile changes are outside this task.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `customer-lookup` gains former-seller access and the ERP title list.
- `sales-dashboard` attributes weekly revenue and the month detail by seller to the seller at issue.

## Impact

- Update response validation, integration coverage, and the published OpenAPI contract. Web and mobile must accommodate nullable credit fields.
- Read existing seller history. Consider an additive index only if the measured queries justify it.
- Enforce seller scoping in the database and keep customer read failures generic in responses and logs.
- Record the attribution decision in a new ADR and summarize the completed change in the change log.
