## Why

S2-21 preserves access to the receivables a seller served after a customer moves to a different portfolio. Weekly revenue credits ERP receivables to the seller who served the customer on their issue date.

## What Changes

- Let former sellers find customers they served and open a record limited to their own ERP receivables.
- **BREAKING** Add `access` and `titles` to the customer record. The six credit fields are nullable for former sellers.
- Attribute ERP revenue by the Recife civil day of each transfer. Keep spreadsheet revenue with the customer's current seller under S2-22.
- Preserve the existing rules for overdue customers, order writes, and other customer consumers. Web and mobile changes are outside this task.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `customer-lookup` gains former-seller access and the ERP title list.
- `sales-dashboard` attributes ERP weekly revenue to the seller at issue.

## Impact

- Update response validation, integration coverage, and the published OpenAPI contract. Web and mobile must accommodate nullable credit fields.
- Read existing seller history. Consider an additive index only if the measured queries justify it.
- Enforce seller scoping in the database and keep customer read failures generic in responses and logs.
- Record the attribution decision in a new ADR and summarize the completed change in the change log.
