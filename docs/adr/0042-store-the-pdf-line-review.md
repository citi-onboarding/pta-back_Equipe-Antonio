---
title: ADR-0042
status: accepted
date: 2026-12-11
owners: [Kaio Barros]
tags: [orders, security, ai, rn-10]
supersedes: null
superseded_by: null
---

# 0042: The review of a PDF order is stored line by line and gates the submission

## Context

ADR-0041 lets a draft with lines to review reach the ERP when the request says
`reviewConfirmed: true`. Nothing records who reviewed what, lines the model
"matched" are never shown, and the confirmation says nothing about the items it
was given for (RN-10).

## Decision

For an order with lines read from a PDF, the seller records one decision per line
(`included` with a product of the order, or `excluded`). The review stores the
user, the time and a SHA-256 digest of `product:quantity` of the order items. The
request carries the items the screen showed; they are compared with the items read
under the order row lock. A submission answers 409 `import-review-required` unless
the stored digest matches the current items. This replaces ADR-0041 for these
orders; ADR-0041 still applies to orders without PDF lines. An `excluded` line
whose product is still in the order, with no `included` line naming it, is
refused with 422: excluding a line takes its item out.

The digest has no price: a price change is not a change the seller made, and the
price confirmation already covers it. The orders module owns the digest and the
locked transaction; the document-triage module writes inside it through a step
injected by the application (ADR-0026).

## Consequences

### Positive

- Every PDF order that reaches the ERP has a recorded decision of its seller for
  the items it was sent with.
- A change in another tab or session makes the review stale.

### Negative

- Every PDF order needs a review, including drafts made before this change.
- A product that became sold by the metre after the review is not asked again.
- A metre item typed by hand into a PDF order is not asked for the S3-39
  confirmation either: adding it changes the items, so the review turns stale and
  the seller reviews the cart again before sending.
- The web must ship with the API.

## Alternatives considered

### Keep the unstored confirmation of ADR-0041

No record of who reviewed what, and nothing ties it to the items.

### Send a digest computed by the server back on save

The digest could come from a read newer than the quantities on screen.

## References

- `openspec/changes/review-pdf-order-lines/`
- [ADR-0026](0026-draft-orders-from-pdf-lines.md)
- [ADR-0041](0041-confirm-the-line-review-at-submission.md)
