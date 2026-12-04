## Why

A seller phones the office to ask whether an order went through. The portal can create and edit drafts, but it has no list of orders, no status history to read, and only the creator can open an order (US-009, US-010, task S2-08).

## What Changes

- New `GET /api/v1/orders`: paginated list, newest first, with customer, seller, date, total, status and ERP number, filtered by `customer`, `status` and, for MANAGER and FINANCE, `seller`.
- `GET /api/v1/orders/{id}` returns the order with its items and its status history (previous status, new status, who by name and role, date and time, note). Names come from the user's seller code; users without one get `name: null`.
- Visibility by role (RN-08, kickoff of 2026-11-25): a SELLER sees the orders the seller created plus those of customers currently in the seller's portfolio; MANAGER and FINANCE see all; ADMIN gets 403; a SELLER without a seller code gets 403.
- **BREAKING** for consumers of `GET /api/v1/orders/{id}`: MANAGER and FINANCE now read it; a seller who may not see an order gets 404 instead of 403; the body gains `history`; `credit` is `null` for a seller reading an order of a customer outside the own portfolio.
- `POST /api/v1/orders` and `PUT /api/v1/orders/{id}/items` keep today's access rules and body.

### In scope

The list, the detail, the history, the visibility rule, their contract, tests, an ADR and a measurement of the list queries to decide about an index.

### Out of scope (non-goals)

Screens (S2-09, S2-03); submit, credit check, ERP send and financial approval (S2-04, S2-05, S2-07); the former seller's billing history and `customer_seller_changes` (ADR-0004); a name column on `users`; a `pageSize` parameter, text or date search, sorting options.

## Capabilities

### New Capabilities

- `order-tracking`: list orders and read one order with its status history, with visibility decided by role, authorship and current portfolio.

### Modified Capabilities

- `order-draft`: reading is no longer restricted to the creator and now follows `order-tracking`; the body returned by creating and replacing items is the order body without history; changing a draft keeps the current rules.

## Impact

- **API:** one new route and a wider detail route in the orders module; `openapi.json` regenerated. S2-09 consumes both; S2-03 sees `history` and a nullable `credit`.
- **Business:** sellers follow their orders without calling the office; the manager and finance see every order.
- **Security:** high risk, the change decides who sees each order. The visibility condition is part of the database query, and no e-mail leaves the server.
- **Database:** no new table or column. An index migration (only `CREATE INDEX`) is added only if the measurement requires it.
- **Observability:** failures stay generic; no personal data in logs.
- **Documentation:** `docs/changes/add-order-tracking.md`, ADR-0017 and both indexes.
