## Why

The fixed three-page receivables cap prevents customers with more than 150 covered titles from submitting orders or refreshing customer data. The ERP already supports pagination, and the shared 15-second deadline provides the operational boundary.

## What Changes

- Read all valid receivable pages reported by the ERP within the existing 15-second deadline.
- Keep completeness, customer identity and duplicate-number checks; fail safely without a partial credit decision or refresh write when pages are invalid or late.
- Replace the obsolete three-page tests with complete-page and deadline cases.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `order-submission`: remove the three-page cap while retaining the shared deadline and fail-closed decision.

The still-active `add-customer-refresh` change owns the `customer-lookup` requirement. Its delta is updated in this branch before implementation, so both active changes describe the same four-page behavior.

## Impact

API: previously refused customers with more than 150 titles can submit and refresh; the existing 503 shape remains for failed reads. Database: refresh can store more titles, with no schema migration. Security: credit decisions still use complete verified financial data. Observability: existing page/error logging remains. No new dependency or deployment change.
