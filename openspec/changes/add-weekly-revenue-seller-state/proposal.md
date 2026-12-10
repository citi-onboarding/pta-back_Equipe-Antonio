## Why

The manager's sales analysis (mobile S2-27) must show a seller's revenue in every state, every seller in a state, or one seller in one state. The weekly revenue route answers only `bySeller` and `byState` as separate cuts, so the crossing cannot be computed. The server already reads each row with seller and state together.

## What Changes

- `GET /api/v1/sales-dashboard/weekly-revenue` gains `bySellerAndState`: one entry per seller and state pair with revenue in either week, with `totalCents` and `previousTotalCents`.
- It is built from the same rows and week windows as the other two cuts, so all three add up to the same totals.
- Out of scope: the web screen, the monthly revenue, the overdue list, attribution rules, ERP calls, a label for customers without a state.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sales-dashboard`: the weekly revenue also answers the crossing of seller and state.

## Impact

- **API:** one additive field in the response and in `openapi.json`; current consumers keep working.
- **Database:** none (no migration, no new query).
- **Security:** same roles as today (MANAGER and FINANCE); same figures, finer cut.
- **Documentation:** `docs/changes/add-weekly-revenue-seller-state.md`; ADR not applicable (local, reversible, additive).
