---
title: ADR-0012
status: accepted
date: 2026-11-30
owners: [Bruno Rodrigues]
tags: [orders, security, credit, rn-04, rn-05, rn-06, rn-08, rn-12, rn-13]
supersedes: null
superseded_by: ADR-0036 (decision 2, status of a refused change)
---

# 0012: Order drafts: server-owned prices, DRAFT-only edits, and shared credit rules

## Context

S2-02 gives the portal its first write routes: a seller creates an order draft for a customer of the own portfolio and fills it with products. Four forces make the decisions below durable rather than local:

- The order tables are the data contract of the whole order flow. S2-04 (credit check), S2-05 (ERP send), S2-07 and S2-08 (financial approval and order list) will read and write them, and the task orders a single migration that already holds every RN-12 state so none of them needs another one.
- A price that came from the browser would be a discount, which the portal does not give (RN-05). A draft that changed after leaving DRAFT could change an order the finance team or the ERP already saw (RN-12).
- Ownership has to be decided: the seller portfolio moves when the ERP synchronization changes a customer's seller (ADR-0004, ADR-0007), so "own order" cannot be inferred from the customer alone.
- The credit calculation (`calculateCredit`, `decideNewOrder`) lived in the customers module, and S2-02, S2-04 and S2-07 need the same figures. A module may not import another module (`AGENTS.md`).

## Decision

1. **The migration only creates.** One migration creates the `OrderStatus` enum with the eight RN-12 states (DRAFT, SENDING, SENT, SEND_ERROR, CREDIT_BLOCKED, AWAITING_FINANCE, APPROVED, REJECTED) and the tables `orders`, `order_items` and `order_status_changes`, with their foreign keys, indexes and CHECK constraints (quantity from 1 to 9,999, prices and totals never negative). Later order tasks add no migration for states.
2. **The owner of an order is its creator** (`orders.created_by_user_id`). Only that SELLER may read or change it, and only while the customer is still in the seller's current portfolio, read from `users.seller_code` and `customers.seller_code` on every request. Another seller, MANAGER, FINANCE, ADMIN and a seller without a seller code get 403; an unknown id gets 404. _Amended on 2026-12-10 by ADR-0036: a seller who cannot read the order gets the same 404 as for an unknown id; 403 stays for a seller who reads it but may not change it, for other roles and for a seller without a seller code._
3. **Prices are owned by the server.** The request carries only product codes and quantities, and its schemas are strict, so any price, subtotal, total or discount key is a 400. Each line stores `products.list_price_cents` as read at the moment of the replacement (a snapshot). Reading a draft shows the stored price, while the description and the unit are the current ones of the product. Repricing at send time belongs to S2-05.
4. **A draft changes only while it is a DRAFT.** The replacement of the items runs in one database transaction that starts with a conditional update of the order row (`status = DRAFT`). The update checks the status and holds the row lock until the commit, so two replacements, or a replacement and a status change, run one after the other. No row matched means 409 `order-not-draft`, with nothing deleted or created.
5. **Editing re-checks eligibility.** A replacement runs `decideNewOrder` again and answers 409 `customer-not-eligible` with the reasons when the customer now has an overdue receivable, is blocked or is inactive. Reading never does. The two 409 problems are told apart by their `type`, not by guessing from the reasons.
6. **The status history starts with an empty previous state.** Creating a draft writes one `order_status_changes` row from nothing (`from_status` null) to DRAFT, with the user and the time, in the same transaction as the order (RN-12).
7. **Creating twice creates two drafts.** There is no idempotency key on `POST /orders`: RN-07 is about the ERP send (S2-05). The order list (S2-08) shows both.
8. **The credit rules live in `src/shared/credit/credit.ts`.** `calculateCredit`, `decideNewOrder` and their types moved there without a change of behavior. They are pure functions of a limit, the unpaid receivables and a date; `src/shared` imports nothing from `src/modules`. `CONTRIBUTING.md` asks for domain-independent code in `src/shared`, and these functions are domain rules, so this is a conscious exception: the task orders the move, the architecture lint tells to promote shared code to `src/shared`, and the alternative (below) was worse.
9. **Metre items are flagged, never converted.** A product whose unit, trimmed and upper-cased, is `M` or `MT` gets `needsReview` true with its quantity unchanged. On 2026-11-30 a local synchronization returned the units CX (6 products), M (7), RL (8) and UN (39); `M` holds the cables sold by the metre, `MT` does not exist and `RL` (roll) is not a metre.

## Consequences

### Positive

- The order flow has one data contract and no migration is needed for states in S2-04, S2-05, S2-07 and S2-08.
- A discount cannot enter through the API, and a draft cannot change after it left DRAFT, even under a race, because the guard and the write are one statement.
- The same credit figures serve the customer record, the order draft and the next order tasks, with one set of tests.
- A seller who loses a customer to the synchronization loses access to that customer's drafts at once.

### Negative

- The stored price can differ from the current table price until S2-05 reprices; the order view must not present it as current.
- Two creations for the same customer leave two drafts that nobody cleans up; an idempotency key or a cleanup would be a new decision.
- `src/shared/credit` holds domain rules, which the contributing guide reserves for domain-independent code. A future reader must not read that as a precedent for moving other module logic into `src/shared`.
- Replacing the items deletes and recreates every line, so a line has no stable identity across edits.
- The ownership rule is strict: a manager or finance user cannot read a seller's draft through these routes. The order list and the finance flow (S2-07, S2-08) will need their own routes.
- The draft does not reserve credit, prices or product availability. The customer and the products are read before the replacement transaction opens, so a synchronization that lands in between can let a product that just became inactive into the draft. S2-05 must re-check the customer, the products and the prices at submit time and must not trust the stored draft.

## Alternatives considered

### One module for products and orders

Putting the product search inside `orders` would save a module. It was not chosen because the search is also read by S2-03 and by the PDF order (F19), and a module may not import another module, so a separate `products` module keeps both consumers free.

### 404 for an order of another seller

It hides that the order exists. It was not chosen because the portfolio rule already answers 403 for customers of other sellers, and one behavior is easier to consume and to test; the order id is an unguessable UUID. Adopted on 2026-12-10 for sellers who cannot read the order by ADR-0036.

### Price from the client, or the live price on every read

A client price makes a discount possible, and a live price on every read changes the total of a draft silently. The server snapshot at the replacement is predictable and cannot be influenced by the browser.

### Composing the credit calculation in `src/app`

`src/app` could pass the customers module's function to the orders module. It was not chosen because three modules need the same pure functions, and a function handed in through the composition root would have to be passed again for every new module.

### One migration per later task

Each of S2-04, S2-05, S2-07 and S2-08 could add the states it needs. It was not chosen because the task asked for a single migration with all eight states, and a state added later would have to alter an enum already in use.

### An idempotency key on `POST /orders`

It would make a double click create one draft. It was not chosen because RN-07 concerns the ERP send and a draft costs nothing; Antonio confirms this when reading the prompt of S2-02.

### Converting metres to rolls

The kickoff of 2026-11-25 said cable in metres goes to review without conversion by roll, because the metres per roll are still an open question to the client.

## References

- Change summary: `docs/changes/add-order-draft.md`
- OpenSpec change: `openspec/changes/archive/2026-11-30-add-order-draft/` (capabilities `order-draft` and `product-lookup`)
- ADR-0004 (seller assignment history), ADR-0007 (portfolio and credit figures decided on every read)
- Business rules RN-01, RN-02, RN-04, RN-05, RN-06, RN-07, RN-08, RN-12, RN-13; kickoff of 2026-11-25
