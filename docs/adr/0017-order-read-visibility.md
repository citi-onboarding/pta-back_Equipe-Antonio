---
title: ADR-0017
status: accepted
date: 2026-12-02
owners: [Bruno Rodrigues]
tags: [orders, security, credit, rn-08, rn-12]
supersedes: null
superseded_by: null
---

# 0017: Orders are readable by the creator or the current portfolio, and hidden as unknown

## Context

S2-08 gives sellers, managers and finance users the list of orders and one order with its status history. ADR-0012 (decision 2) let only the creating seller read an order and noted that the order list and the finance flow would need wider reads. RN-08 limits a seller to the own portfolio, and the kickoff of 2026-11-25 added a transfer rule: after a customer changes seller, the new seller sees the whole history and the former seller keeps seeing what that seller created until the change. ADR-0007 deferred the former-seller rule to a Sprint 2 task. This decides who sees each order, so it must hold for every later route that reads orders.

## Decision

This amends decision 2 of ADR-0012 **for reads only**; changing an order keeps that decision.

1. **A SELLER may read an order the seller created, or one of a customer whose current `customers.seller_code` equals the seller's `users.seller_code`**, read on every request. MANAGER and FINANCE read every order. ADMIN and a SELLER without a seller code get 403.
2. **The rule is part of the database query**, for the list, its count and the single order. Filters are combined with it through `AND` and never replace it.
3. **An order the reader may not see is answered 404**, with the same problem as an unknown id, following the decision of 2026-11-29 on not revealing that a record exists.
4. **A seller outside the customer's current portfolio gets `credit: null`**, and the customer's receivables are not read (ADR-0007).
5. **Authorship, not the seller change log, marks the former seller's orders.** ADR-0004 foresaw `customer_seller_changes` for former sellers. For orders it is not needed: an order can only be created by the seller who holds the customer, so `orders.created_by_user_id` already means "created until the transfer", and the answer does not depend on when a synchronization noticed the change. This delivers the order part of what ADR-0007 deferred; the former seller's billing history stays out.
6. **Who changed a status is shown as a role and the seller code** (`name`, `null` for users without one). The e-mail is never selected.

## Consequences

### Positive

- One condition covers list, count and detail, and a transfer takes effect on the next request in both directions.
- No new table, column or migration.
- No e-mail leaves the server through the history, and no current credit figure of a customer reaches a seller who no longer holds it.

### Negative

- `PUT /orders/{id}/items` still answers 403 where `GET` answers 404, so a caller who already knows the UUID of an order can learn that it exists. The id is unguessable and the trade-off is accepted (see "404 for an order of another seller" in ADR-0012). Resolved on 2026-12-10 by ADR-0036: every order write answers 404 to a seller who cannot read the order.
- For RN-12, changes made by MANAGER and FINANCE are identified by role only until `users` has a name column.
- The `seller` filter of the list matches the seller code stored when the order was created. After a portfolio transfer, filtering by the new seller does not return the earlier orders, although that seller sees them through the portfolio.
- The name in the history is the seller code the user has today, not the one the user had when the status changed.
- The `credit` of the order detail is today's position, from the stored limit and unpaid receivables; it does not count orders still in flight.
- The seller visibility condition reads `orders` joined to `customers` without a dedicated index. The measurement with 10,000 orders did not justify one.
- A later route that reads orders must apply the same condition; nothing in the database enforces it.

## Alternatives considered

### Deriving the former seller's visibility from `customer_seller_changes`

It records the transfers the synchronization saw, with the time it saw them. It was not chosen because it would add a time comparison to every read and could hide or show orders created between the transfer in the ERP and its detection.

### 403 for an order the reader may not see

It matches the write routes and the customer record. It was not chosen because for orders the task asks not to confirm that an order exists.

### Showing the current credit to any reader

It keeps `credit` always present. It was not chosen because a former seller would keep reading the credit position of a customer that left the portfolio.

### A name column on users

It would name managers and finance users in the history. It was not chosen because it needs a migration and changes to provisioning, outside this task.

## References

- Change summary: `docs/changes/add-order-tracking.md`
- OpenSpec change: `openspec/changes/archive/2026-12-02-add-order-tracking/` (capabilities `order-tracking` and `order-draft`)
- ADR-0004, ADR-0007, ADR-0012
- Business rules RN-08 and RN-12; kickoff of 2026-11-25
