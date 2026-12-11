## Why

Successive administrator-triggered rounds can consume the shared ERP quota as soon as the previous lease is released.

## What Changes

- Allow one session-triggered start every five minutes across administrators.
- Return 429 with Retry-After for an early session trigger.
- Preserve scheduler cadence, overlap handling, and order submission.

## Capabilities

### Modified Capabilities

- `erp-sync`: Limit session-triggered starts.

## Impact

An additive migration marks new session runs. The run endpoint gains a documented rate-limit response. Existing records and credentials are unaffected.
