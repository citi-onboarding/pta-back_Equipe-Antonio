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

Measured on 2026-12-02 on a throwaway `postgres:17-alpine` container with all migrations, 10,000 synthetic orders over 120 customers and 5 sellers, after `ANALYZE`, running `EXPLAIN (ANALYZE, BUFFERS)` on each statement the list issues (second run, warm cache).

**Decision: no index migration.** The MANAGER page query took 9.7 ms, below the 50 ms threshold of P7; the SELLER page query took 8.0 ms. Revisit if the order volume grows by an order of magnitude.

```text
=== MANAGER, no filter, page 1 (10000 orders)

SELECT COUNT(*) AS "_count$_all" FROM (SELECT "public"."orders"."id" FROM "public"."orders" WHERE 1=1 OFFSET $1) AS "sub"
params: ["0"]

Aggregate  (cost=359.00..359.01 rows=1 width=8) (actual time=2.691..2.693 rows=1 loops=1)
  Buffers: shared hit=134
  ->  Seq Scan on orders  (cost=0.00..234.00 rows=10000 width=16) (actual time=0.011..1.618 rows=10000 loops=1)
        Buffers: shared hit=134
Planning:
  Buffers: shared hit=37
Planning Time: 0.522 ms
Execution Time: 2.725 ms

SELECT "public"."orders"."id", "public"."orders"."seller_code", "public"."orders"."created_at", "public"."orders"."total_cents", "public"."orders"."status"::text, "public"."orders"."erp_order_number", "public"."orders"."customer_code" FROM "public"."orders" WHERE 1=1 ORDER BY "public"."orders"."created_at" DESC, "public"."orders"."id" DESC LIMIT $1 OFFSET $2
params: ["20","0"]

Limit  (cost=550.10..550.15 rows=20 width=77) (actual time=9.617..9.624 rows=20 loops=1)
  Buffers: shared hit=154
  ->  Sort  (cost=550.10..575.10 rows=10000 width=77) (actual time=9.614..9.617 rows=20 loops=1)
        Sort Key: created_at DESC, id DESC
        Sort Method: top-N heapsort  Memory: 29kB
        Buffers: shared hit=154
        ->  Seq Scan on orders  (cost=0.00..284.00 rows=10000 width=77) (actual time=0.264..4.761 rows=10000 loops=1)
              Buffers: shared hit=154
Planning:
  Buffers: shared hit=34
Planning Time: 0.349 ms
Execution Time: 9.679 ms

SELECT "public"."customers"."erp_code", "public"."customers"."company_name" FROM "public"."customers" WHERE "public"."customers"."erp_code" IN ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) OFFSET $21
params: ["C101","C52","C64","C12","C69","C11","C36","C37","C15","C25","C40","C29","C37","C111","C31","C49","C65","C71","C76","C58","0"]

Seq Scan on customers  (cost=0.05..3.85 rows=20 width=15) (actual time=0.020..0.045 rows=19 loops=1)
  Filter: (erp_code = ANY ('{C101,C52,C64,C12,C69,C11,C36,C37,C15,C25,C40,C29,C37,C111,C31,C49,C65,C71,C76,C58}'::text[]))
  Rows Removed by Filter: 101
  Buffers: shared hit=2
Planning:
  Buffers: shared hit=20
Planning Time: 0.331 ms
Execution Time: 0.060 ms

=== SELLER, no filter, page 1 (2000 orders)

SELECT COUNT(*) AS "_count$_all" FROM (SELECT "public"."orders"."id" FROM "public"."orders" LEFT JOIN "public"."customers" AS "j0" ON ("j0"."erp_code") = ("public"."orders"."customer_code") WHERE ("public"."orders"."created_by_user_id" = $1 OR ("j0"."seller_code" = $2 AND ("j0"."erp_code" IS NOT NULL))) OFFSET $3) AS "sub"
params: ["9e96d4bd-706e-4fa2-905f-7e9c6d0fb1c3","Seller 1","0"]

Aggregate  (cost=311.29..311.30 rows=1 width=8) (actual time=6.696..6.700 rows=1 loops=1)
  Buffers: shared hit=136
  ->  Hash Left Join  (cost=4.70..266.29 rows=3600 width=16) (actual time=0.160..6.466 rows=2000 loops=1)
        Hash Cond: (orders.customer_code = j0.erp_code)
        Filter: ((orders.created_by_user_id = '9e96d4bd-706e-4fa2-905f-7e9c6d0fb1c3'::uuid) OR ((j0.seller_code = 'Seller 1'::text) AND (j0.erp_code IS NOT NULL)))
        Rows Removed by Filter: 8000
        Buffers: shared hit=136
        ->  Seq Scan on orders  (cost=0.00..234.00 rows=10000 width=20) (actual time=0.009..1.419 rows=10000 loops=1)
              Buffers: shared hit=134
        ->  Hash  (cost=3.20..3.20 rows=120 width=13) (actual time=0.124..0.125 rows=120 loops=1)
              Buckets: 1024  Batches: 1  Memory Usage: 14kB
              Buffers: shared hit=2
              ->  Seq Scan on customers j0  (cost=0.00..3.20 rows=120 width=13) (actual time=0.007..0.047 rows=120 loops=1)
                    Buffers: shared hit=2
Planning:
  Buffers: shared hit=26
Planning Time: 0.754 ms
Execution Time: 6.793 ms

SELECT "public"."orders"."id", "public"."orders"."seller_code", "public"."orders"."created_at", "public"."orders"."total_cents", "public"."orders"."status"::text, "public"."orders"."erp_order_number", "public"."orders"."customer_code" FROM "public"."orders" LEFT JOIN "public"."customers" AS "j0" ON ("j0"."erp_code") = ("public"."orders"."customer_code") WHERE ("public"."orders"."created_by_user_id" = $1 OR ("j0"."seller_code" = $2 AND ("j0"."erp_code" IS NOT NULL))) ORDER BY "public"."orders"."created_at" DESC, "public"."orders"."id" DESC LIMIT $3 OFFSET $4
params: ["9e96d4bd-706e-4fa2-905f-7e9c6d0fb1c3","Seller 1","20","0"]

Limit  (cost=380.08..380.13 rows=20 width=77) (actual time=7.900..7.910 rows=20 loops=1)
  Buffers: shared hit=136
  ->  Sort  (cost=380.08..389.08 rows=3600 width=77) (actual time=7.898..7.904 rows=20 loops=1)
        Sort Key: orders.created_at DESC, orders.id DESC
        Sort Method: top-N heapsort  Memory: 29kB
        Buffers: shared hit=136
        ->  Hash Left Join  (cost=4.70..284.29 rows=3600 width=77) (actual time=0.132..6.823 rows=2000 loops=1)
              Hash Cond: (orders.customer_code = j0.erp_code)
              Filter: ((orders.created_by_user_id = '9e96d4bd-706e-4fa2-905f-7e9c6d0fb1c3'::uuid) OR ((j0.seller_code = 'Seller 1'::text) AND (j0.erp_code IS NOT NULL)))
              Rows Removed by Filter: 8000
              Buffers: shared hit=136
              ->  Seq Scan on orders  (cost=0.00..234.00 rows=10000 width=65) (actual time=0.011..1.412 rows=10000 loops=1)
                    Buffers: shared hit=134
              ->  Hash  (cost=3.20..3.20 rows=120 width=13) (actual time=0.089..0.090 rows=120 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 14kB
                    Buffers: shared hit=2
                    ->  Seq Scan on customers j0  (cost=0.00..3.20 rows=120 width=13) (actual time=0.007..0.035 rows=120 loops=1)
                          Buffers: shared hit=2
Planning:
  Buffers: shared hit=10
Planning Time: 0.568 ms
Execution Time: 8.009 ms

SELECT "public"."customers"."erp_code", "public"."customers"."company_name" FROM "public"."customers" WHERE "public"."customers"."erp_code" IN ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) OFFSET $21
params: ["C15","C25","C40","C65","C90","C110","C25","C25","C20","C95","C105","C15","C25","C50","C25","C75","C105","C20","C10","C10","0"]

Seq Scan on customers  (cost=0.05..3.85 rows=20 width=15) (actual time=0.021..0.044 rows=12 loops=1)
  Filter: (erp_code = ANY ('{C15,C25,C40,C65,C90,C110,C25,C25,C20,C95,C105,C15,C25,C50,C25,C75,C105,C20,C10,C10}'::text[]))
  Rows Removed by Filter: 108
  Buffers: shared hit=2
Planning Time: 0.113 ms
Execution Time: 0.058 ms
```
