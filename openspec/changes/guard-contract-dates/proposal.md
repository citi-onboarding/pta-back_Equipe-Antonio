## Why

A contract row accepted by the database can have a notice deadline outside the API's civil-date range, causing the entire manager list to fail. The import also accepts dates whose computed deadline is outside that range.

## What Changes

- Reject contract terms whose calculated notice deadline cannot be represented as a four-digit civil date, at import and in the database.
- Add regression tests for invalid and valid boundary dates. Preserve the existing calculation and response.
- Out of scope: editing contracts, alerts, and changes to the end-date business rule.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `contract-deadlines`: stored and imported terms must yield a representable notice deadline.

## Impact

An additive database constraint protects future writers, including F20; existing invalid rows must be corrected before migration. The import rejects invalid terms without printing values. No API shape, authorization, dependencies, or logging changes. Document the migration and verification.
