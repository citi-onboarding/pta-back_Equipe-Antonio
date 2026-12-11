## Why

The order journey has isolated tests but lacks a real-login, migrated-database HTTP test that proves a credit block and finance approval cannot create duplicate ERP orders. This test-only change adds evidence for the complete seller and finance journey and records defects separately.

## What Changes

- Add application-level integration tests for credit blocking, returning to draft, finance approval, repeated clicks, stale delivery reconciliation, and ERP rate limiting.
- Extend the synthetic ERP test fixture only where needed for realistic pagination and `Retry-After` responses.
- Mark current contract or implementation defects A1, A2, A3, and A4 as expected failures for separate fixes.
- No production code, API contract, database schema, dependency, or runtime behavior changes in this branch.

## Capabilities

### New Capabilities

None. The test branch introduces no user-facing capability.

### Modified Capabilities

None. The tests target existing `order-draft`, `order-submission`, `credit-approval`, `order-delivery`, and `order-tracking` contracts. A1, A3 and A4 are intended contract changes for their separate fix branches, not this one.

## Impact

Business and security: regression evidence for one ERP order per portal order, finance limits, authorization, and session-backed access. API, migration, observability, and deployment: no change. Test code: `src/app/order-lifecycle.integration.test.ts` and `tests/support/fake-orders-erp.ts`. Documentation: this OpenSpec change and a post-verification change summary.
