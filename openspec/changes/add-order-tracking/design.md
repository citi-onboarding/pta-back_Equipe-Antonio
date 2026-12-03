## Context

See `proposal.md`. The orders module has `POST /orders`, `GET /orders/{id}` and `PUT /orders/{id}/items`, all for the creating SELLER (ADR-0012, decision 2). `orders` already stores `seller_code`, `erp_order_number` and `created_at`, with indexes on `(created_by_user_id, created_at DESC)` and `(customer_code)`; `order_status_changes` is indexed on `(order_id, changed_at)`. `users` has no name column. Open PR #27 (S2-04) edits the same files; this change does not depend on it.

## Goals / Non-Goals

**Goals:** one visibility rule shared by list and detail, applied inside the database query; a contract that S2-09 can consume; failures that leak nothing.

**Non-Goals:** changing write access, adding names to users, paginating the history, using `customer_seller_changes`.

## Decisions

### Decisions taken with the user on 2026-12-02

- **D1** `changedBy.name` is the user's `users.seller_code`, or `null`. A seller's code is the seller's name; MANAGER and FINANCE have none and the screen shows the role. The e-mail is never selected. Rejected: a migration adding names.
- **D2** `credit` is `null` when the reader is a SELLER and the customer's current seller code differs from the reader's; the receivables are then not read (ADR-0007). Rejected: showing the current credit of a customer the seller no longer holds.
- **D3** A SELLER without a seller code gets 403 on list and detail, before any order query.
- **D4** The seller of an order is `orders.seller_code`, used by the `seller` field and filter; a transfer does not change it.

### Planning defaults

- **P1** Page size fixed at 20, no `pageSize`; `page` 1 to 100,000, default 1; `totalPages = ceil(count / 20)`.
- **P2** Order by `createdAt` desc, then `id` desc.
- **P3** `customer`, `status` and `seller` match exactly; filters combine with AND; undeclared keys are ignored.
- **P4** History by `changedAt` asc, then row `id` asc; `note` verbatim or `null`.
- **P5** The detail adds only `history` and makes `credit` nullable; no `createdAt`, `seller` or `erpOrderNumber`.
- **P6** Only reads widen; write routes are unchanged.
- **P7** No index migration unless the MANAGER list query takes more than 50 ms with 10,000 orders.

### Visibility is a `where` condition built in one place

A seller scope is `{ OR: [created by me, customer currently in my portfolio] }`, combined with the filters through `AND` so a filter cannot overwrite the `OR`; page and count use the same condition, and the detail uses it with the id. Rejected: fetching and filtering in memory (leaks counts and loads others' data), and deriving visibility from `customer_seller_changes` (an order can only be created by the seller who holds the customer, so authorship already marks the former seller's orders, without depending on when a synchronization noticed the transfer).

### Reads and writes load the order differently

Reads resolve a scope (MANAGER and FINANCE unrestricted, SELLER restricted) and answer 404 for anything invisible, as decided on 2026-11-29 for not revealing that an order exists. Writes keep the creator-only path with its 403.

### Two response schemas

`Order` (POST, PUT) is unchanged. `OrderDetail` (GET) adds `history` and makes `credit` nullable, so write consumers keep a non-null `credit`.

## Risks / Trade-offs

- A filter replaces the visibility condition → combine with `AND`; tests filter as each seller.
- `totalPages` reveals other sellers' volume → same condition for the count.
- The e-mail reaches the history through a broad include → explicit select and a response schema that strips unknown keys.
- `PUT` answers 403 where `GET` answers 404, so a caller who knows a UUID can learn that the order exists → accepted; the id is unguessable.
- MANAGER and FINANCE changes show only the role (`name: null`) until `users` has a name column → accepted for RN-12.
- The S2-04 `note` carries credit figures of the submission moment → returned as stored; only the creator submits, while holding the customer.
- Conflicts with PR #27 and PR #25 → whoever merges second rebases and regenerates `openapi.json`.

## Migration Plan

No schema change is expected. If the measurement crosses 50 ms, one migration with only `CREATE INDEX` on `orders (created_at DESC, id DESC)`. Rollback is a code revert.

## Query measurement

Pending (task 3.6).
