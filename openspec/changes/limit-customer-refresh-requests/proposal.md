## Why

A single user can use up the shared ERP quota by refreshing many different customers in quick succession.

## What Changes

- Limit each authenticated user to five ERP-backed refresh starts per rolling minute.
- Return 429 with Retry-After when the user's limit is reached.
- Preserve the per-customer window, the scheduler, and order submission.

## Capabilities

### Modified Capabilities

- `customer-lookup`: Limit manual customer refresh starts per user.

## Impact

An additive migration stores each user's recent refresh starts. The existing refresh endpoint gains a rate-limit problem variant. No credentials or customer data are stored by the limiter.
