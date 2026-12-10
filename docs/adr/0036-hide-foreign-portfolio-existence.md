---
title: ADR-0036
status: accepted
date: 2026-12-10
owners: [Antonio Neto]
tags: [customers, orders, security, rn-08]
supersedes: ADR-0007 (out-of-scope answers) and ADR-0012 (decision 2, status of a refused change)
superseded_by: null
---

# 0036: Answer 404 to what a seller cannot read, and 403 only to what the seller reads

## Context

ADR-0007 answered 403 to a seller who opened an existing customer of another portfolio and 404 to a code that does not exist. It accepted, with the project manager's confirmation of 2026-11-29, that a seller could therefore learn which codes exist. ADR-0012 answered 403 to any seller other than the creator who tried to change an order. ADR-0017 already hid orders the reader may not see behind 404, but only on reads.

The S3-33 permission matrix (finding A1) showed the effect: `GET /customers/{code}` and `POST /orders` answered 403 for a customer of another portfolio and 404 for an unknown code. ERP customer codes are short and easy to guess, so any seller could list the customers of every portfolio (RN-08). The first correction answered 404 to every seller other than the creator on order writes, which hid nothing: the current portfolio seller already reads that order with 200 (ADR-0017).

## Decision

On 2026-12-10, Antonio (`AntonioNetoG`), the project manager, confirmed replacing the 403 accepted on 2026-11-29 with this rule:

1. **What a seller cannot read looks missing.** A customer outside the seller's portfolio (current or former, as in S3-16) on `GET /customers/{code}`, a customer outside the current portfolio on `POST /orders` and on `POST /document-triage/{id}/order-draft`, and an order the seller cannot read (ADR-0017) on every order write (`PUT items`, `submit`, `retry`, `forward`, `back-to-draft`) are answered exactly like an unknown code or id: 404 with the same `type`, `title` and `detail`, after the same reads.
2. **What a seller reads but may not change is 403.** A seller who reads an order (as its creator, or through the customer's current portfolio) but may not change it, because the seller did not create it or created it and lost the customer, gets 403. That answer reveals nothing the seller does not already read.
3. **Role and missing seller code stay 403.** MANAGER, FINANCE and ADMIN where they may not act, and a SELLER without a seller code, get 403 even for a code that does not exist.
4. **New orders use the current portfolio only.** The orders module does not read the portfolio history, so a former seller asking for a new order gets 404, like any customer outside the current portfolio. The portal does not offer a new order to a former seller (`newOrder: null`).
5. The permission matrix (`src/app/access-matrix.integration.test.ts`) compares status and body of "outside the portfolio" and "does not exist" for every route that takes a customer code or an order id.

## Consequences

### Positive

- A seller can no longer tell which customer codes or order ids exist outside their portfolio.
- The 403 keeps its meaning for the reader of an order, so the portal can explain "you cannot change this order" instead of "order not found" for an order it shows.
- The `customerExists` reads, used only to choose between 403 and 404, are gone.

### Negative

- **Breaking for clients:** `GET /customers/{code}`, `POST /orders` and the document order draft answer 404 where they answered 403. The portal already shows the same text for both on a customer record.
- A former seller who tries to create an order for a customer they served gets "customer not found" instead of "forbidden".

## Alternatives considered

### Keep 403 for another portfolio (ADR-0007)

Rejected: it leaks the existence of short, guessable ERP codes, which is what A1 found.

### 404 to every seller other than the creator on order writes

Rejected: it hides nothing from the current portfolio seller, who reads the order with 200, and makes the portal show "order not found" for an order on screen.

### Read the portfolio history in the orders module to keep 403 for a former seller

Rejected for now: the history query belongs to the customers module, and modules do not import each other. The portal does not offer the operation to a former seller.

## References

- OpenSpec change `hide-foreign-portfolio-existence`; `docs/changes/hide-foreign-portfolio-existence.md`.
- ADR-0007, ADR-0012 (decision 2), ADR-0017.
- Back pull requests #67 (permission matrix) and #69 (A1 correction), task S3-33.
