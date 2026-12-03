## Why

The S2-08 review found that an empty seller code can be used as a portfolio and that an order list can report a page and a total derived from different database states.

## What Changes

- Reject empty seller codes on order reads.
- Calculate each page and its total from the same set of matching orders, including during concurrent writes.
- Clarify that the privileged seller filter matches the exact seller code recorded at order creation.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `order-tracking`: reject empty seller codes and keep the order list consistent within a request.

## Impact

Only order tracking changes. No migration, response shape, new log, or additional personal data is required. The contract description and the existing S2-08 change summary are updated. User provisioning, the history actor representation in ADR-0017, order submission, and the web UI are outside this review change.
