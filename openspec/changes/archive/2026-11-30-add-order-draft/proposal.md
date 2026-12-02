## Why

Today the DistriLux sellers type every order into the ERP by hand, look up prices and mistype product codes. Sprint 2 builds the order in the portal. This change (task S2-02) is the base: a seller can save an order draft on the server, built from the ERP list prices. The screens (S2-03), the credit check and the ERP send (S2-04, S2-05) and the order list (S2-08) all depend on it.

## What Changes

- A product search for signed-in sellers, managers and finance users (active products only).
- A draft order for a customer of the seller's own portfolio: create it, replace its items, read it back with the total and the credit position.
- Item rules: active product only, one line per product (repeated products are summed), integer quantity 1 to 9,999, at most 50 lines, items in metres flagged "for review" without any conversion.
- New tables for orders, order items and status history, with all eight RN-12 states, created by one migration so later tasks add none.
- The credit calculation (`calculateCredit`, `decideNewOrder`) moves to `src/shared/credit/` with no behavior change, because three modules need it and a module may not import another module.
- Decisions D1-D6 and P1-P6 of the approved prompt `prompts/S2-02.md` are recorded in `design.md`.
- Risk is **high** (D5): first write routes with portfolio permission, and the credit calculation moves. Antonio reviews the PR and merges.

Non-goals: credit check against the order total and any blocking (RN-03, S2-04); sending to the ERP and idempotency (RN-07, S2-05); any status change out of DRAFT; the order list (S2-08); screens (S2-03); the PDF order (F19); repricing at send time; metre-to-roll conversion; discounts; former-seller visibility (ADR-0004).

## Capabilities

### New Capabilities

- `order-draft`: create, change and read an order draft for a customer of the seller's portfolio, with the stored status history, ERP list prices, item rules, total and credit position.
- `product-lookup`: search active products by code or description.

### Modified Capabilities

None. The customer record keeps its behavior; only the place of the credit calculation changes (an internal move, covered by the unchanged `customer-lookup` scenarios).

## Impact

- **API**: new `GET /api/v1/products`, `POST /api/v1/orders`, `PUT /api/v1/orders/{id}/items`, `GET /api/v1/orders/{id}`; additive, `openapi.json` regenerated. S2-03 consumes this exact contract.
- **Database**: one new migration that only creates the `OrderStatus` enum, three tables, their indexes and constraints. No change to existing tables. One existing integration test (sales dashboard) edits its two `TRUNCATE` lines because of the new foreign key.
- **Security**: the price never comes from the client; the portfolio condition is part of the query and the seller code is read on every request; a draft cannot change outside DRAFT; database errors are rethrown without message or cause (ADR-0007).
- **Business**: RN-04, RN-05, RN-06, RN-08, RN-12, RN-13 and the kickoff rule of 2026-11-25 (an overdue customer cannot start a new order).
- **Observability**: nothing new is logged; no bodies, names or codes.
- **Documentation**: `docs/changes/add-order-draft.md` and ADR-0012.
