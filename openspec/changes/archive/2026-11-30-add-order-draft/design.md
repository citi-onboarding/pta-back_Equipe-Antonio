## Context

See proposal.md for motivation. The approved prompt `prompts/S2-02.md` (gate 1 approved) holds the full investigation; this design records the decisions it fixed.

Constraints: `src/app → src/modules → src/shared`; a module never imports a module; no barrels; Zod at every boundary and `sendValidated` for answers; ADR-0007 (portfolio inside the query, seller code read on every request, database errors rethrown without message or cause); applied migrations are never edited. The pattern to copy is the `customers` module (S1-18). POST and PUT routes are new in the project. `calculateCredit` and `decideNewOrder` live in `customers.service.ts` today, but S2-04 and S2-07 need them too.

## Goals / Non-Goals

**Goals:** ship the order draft contract that S2-03 consumes; create every table and state needed by the order flow in one migration; move the credit functions to `src/shared/credit/` without changing behavior.

**Non-Goals:** credit blocking, ERP send, transitions out of DRAFT, order list, screens, repricing, idempotency key for creation. See proposal.md.

## Decisions

**D1 Ownership.** The owner is `orders.created_by_user_id`. Other sellers, MANAGER, FINANCE and ADMIN get 403; unknown id 404; the portfolio of the customer is re-checked on every GET and PUT against the current `users.seller_code`; a seller without a code gets 403 everywhere. _Rejected:_ 404 for foreign orders (hides the case from tests and from S2-03; the portfolio rule elsewhere already answers 403).

**D2 Eligibility on edit.** PUT re-runs `decideNewOrder` and answers 409 with `reasons`; GET never does. Two 409 problem types tell the cases apart: `order-not-draft` and `customer-not-eligible`.

**D3 Shapes.** POST 201 and PUT 200 return the GET body; PUT accepts `items: []`; `GET /products` needs `search` of 2 to 100 trimmed characters (as customers).

**D4 Status codes.** Shape errors checked by Zod are 400 (quantity, undeclared keys including any price, `productCode`, more than 50 raw items, non-UUID id). Rules that need data are 422 (inactive or unknown product, summed quantity above 9,999, total above 2,147,483,647 cents). Not DRAFT is 409. A 50-line guard after summing is unreachable over HTTP and is kept only with a direct unit test of the service.

**D5 Risk high.** First write routes with portfolio permission, and the credit calculation moves; Antonio reviews and merges.

**D6 Tests of the moved functions.** The two `describe` blocks move verbatim to `src/shared/credit/credit.test.ts`; the customers service test drops them and what they leave unused; no re-export remains in `customers.service.ts`.

**P1 Separate `products` module** (rejected: product route inside orders). The search is read by S2-03 and F19; modules cannot share code, so orders reads products through its own small query.

**P2 Price snapshot.** The line price is `products.list_price_cents` at the PUT; GET shows the stored price, description and unit live. S2-05 reprices at send (RN-05). _Rejected:_ price from the client (a browser-made discount); live price on every GET (a draft total that moves silently).

**P3 First status row.** `from_status` is nullable; creation writes null → DRAFT with the user and time (RN-12), in the same transaction as the order.

**P4 Credit position.** `exceedsCents = max(0, total − available)`; `available` is `calculateCredit` today in Recife. Nothing is blocked here.

**P5 Metre units** are the trimmed, upper-cased `M` and `MT` (a constant of the orders module). After a local synchronization on 2026-11-30 (60 products), `SELECT unit, count(*) FROM products GROUP BY unit` returned `CX` 6, `M` 7, `RL` 8 and `UN` 39. `M` holds seven cables sold by the metre; `MT` does not appear (kept as a safe alias); `RL` (roll) is not metre, so rolls are not flagged.

**P6 No idempotency on POST.** Two POSTs make two drafts; RN-07 concerns the ERP send (S2-05). A key would be a new decision.

**Credit to `src/shared/credit/`.** Pure functions needed by three modules. `CONTRIBUTING.md` asks for domain-independent code in shared; the task orders this move and the architecture lint says to promote shared code. _Rejected:_ composing in `src/app` (three modules need the same pure functions). Recorded in ADR-0012.

**Concurrency.** PUT runs in one database transaction: a conditional update of the order (`status = DRAFT`, set total) takes the row lock and counts the rows (0 means 409), then the items are deleted and recreated. Two PUTs, or a PUT and a status change, serialize.

**Migration.** Only CREATE: the `OrderStatus` enum, `orders`, `order_items` (unique order+product, `ON DELETE CASCADE`), `order_status_changes`, indexes and CHECKs (`quantity` 1 to 9,999, `unit_price_cents >= 0`, `total_cents >= 0`) on the new tables only. Foreign keys are added on the new tables only. Compatible with deployed environments: no existing table changes.

## Risks / Trade-offs

- Two drafts per customer clutter S2-08 → documented; a later key is a new decision.
- Merge order with S2-04/S2-07 on `credit.ts`, `create-app.ts`, `openapi.json` → whoever merges second rebases and regenerates `openapi.json`.
- New foreign keys break integration tests that `TRUNCATE customers` → the two statements in the sales-dashboard integration test also list the new tables.
- Unknown real metre unit → constant plus PR note; no change without evidence.
- The task's example numbers do not add up → tests compute their own totals.
- A database message could leak a company name → generic error for reads and writes.
