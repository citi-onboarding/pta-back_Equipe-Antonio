## Why

A creator who later gains a finance role can reject their own waiting order, despite the intended separation between order creation and financial decisions. The S3-38 journey reproduced this authorization gap.

## What Changes

- Reject a creator's own order with 403, even if that creator now has FINANCE or MANAGER role.
- Preserve the waiting order and its history when that rejection is denied.
- Turn the S3-38-A2 expected-failure test into a passing regression test.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `credit-approval`: extend the existing creator separation rule to rejection.

## Impact

API: one authorization outcome changes from 200 to 403; update the existing 403 response description in the generated OpenAPI contract. Security: prevents self-rejection. Database, migration, dependencies, observability and deployment: no change. Documentation: change summary; no ADR because this is a local rule already chosen in the task.
