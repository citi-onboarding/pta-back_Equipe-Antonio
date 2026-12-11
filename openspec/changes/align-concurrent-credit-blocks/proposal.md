## Why

Two simultaneous submissions of the same draft above the credit limit both read the ERP, but the second finds the order already CREDIT_BLOCKED by the first and answers `order-not-draft`. The seller sees a different, confusing answer for the same click (S3-38-A4).

## What Changes

- A submission that read the order as DRAFT and finds it CREDIT_BLOCKED inside its transaction answers the same `order-submit-blocked` 409, with the same reasons and figures, when its own decision is the same limit-only block over the same stored lines and prices.
- It writes nothing: one status change, one history entry, no ERP order.
- In every other case it keeps today's answers. A submission that starts when the order is already CREDIT_BLOCKED still answers `order-not-draft`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `order-submission`: a concurrent duplicate of a credit block gets the same blocked answer.

## Impact

**API:** same route and existing 409 types; only which one the duplicate gets. **Database:** none. **Security:** a seller who lost the customer gets 403 and no figures. **Observability:** unchanged. No new dependency; A1–A3 are out of scope.
