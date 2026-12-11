---
title: ADR-0041
status: accepted
date: 2026-12-10
owners: [Bruno Rodrigues]
tags: [orders, security, ai, rn-10]
supersedes: null
superseded_by: ADR-0042 (orders with PDF lines)
---

# 0041: The seller confirms the line review at submission, and it is not stored

## Context

A draft made from a PDF marks lines to review (a metre item, an unmatched or repeated product), and hand-typed metre items are marked too. `POST /api/v1/orders/{id}/submit` ignored every mark, so a draft read by the AI could reach the ERP unreviewed (S3-39-A2, RN-10). The portal has no way to mark a single line as reviewed.

## Decision

_Superseded on 2026-12-11 by ADR-0042 for orders with lines read from a PDF: they need the stored review of their current items; this decision still applies to every other order._ An order needs review when an item is marked for review, when an item's product is sold by the metre today, or when a PDF line of the order is not `matched`. Its submission is refused with 422 `order-review-required` unless the body says `reviewConfirmed: true`. The confirmation is a statement about this request only: it is not stored and needs no migration. Retry and financial approval do not ask again, because they send content that already passed the submission.

The orders module receives the import-line read as a required dependency injected by the application (ADR-0026).

The project manager accepted this decision on 2026-12-11 (review of S3-39, decision D1), with the portal asking for an explicit tick before it sends the confirmation. A stored review per line stays as a follow-up.

## Consequences

### Positive

- A draft with lines to review cannot reach the ERP without an explicit act of the seller.
- Metre orders stay sendable.

### Negative

- There is no record of who confirmed the review.
- A client must send the new field; the web changes in the same delivery.
- Orders already CREDIT_BLOCKED or AWAITING_FINANCE at deploy time are approved without the check.

## Alternatives considered

### Refuse every order with a metre item or a line to review

Nothing can mark a line as reviewed, so every metre order would be unsendable.

### Store a review per line

It needs a migration, new routes and screens. It can replace this decision if an audit of the review is required.

## References

- `openspec/changes/prove-ai-human-decision/`
- [ADR-0026](0026-draft-orders-from-pdf-lines.md)
