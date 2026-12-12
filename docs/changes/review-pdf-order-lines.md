---
change_id: review-pdf-order-lines
date: 2026-12-11
status: in-progress
owners: [Kaio Barros]
tags: [orders, document-triage, ai, security, rn-10]
related_adrs: [ADR-0042]
openspec_change: openspec/changes/review-pdf-order-lines/
---

# IA-04 Recorded review of PDF order lines

## Objective

A draft read from a PDF leaves DRAFT only with a recorded human decision on every
line, and no product is chosen on weak evidence (RN-10).

## Change made

- `PUT /api/v1/orders/{id}/import-review` and the tables `order_import_reviews`
  and `order_import_lines.decision`/`decided_product_code`.
- The submission requires a review of the current items; the S3-39 confirmation
  stays for orders without PDF lines.
- A proposed code is chosen only when it is the single best catalog result of the
  line's own text and shares a significant word with its description; a printed
  code needs that word too.
- An offline command compares recorded readings with a human answer sheet.

## Resulting behavior

- Unreviewed or outdated PDF orders: 409 `import-review-required` before any ERP
  read, even through the API, and before the 503 when sending is turned off; a
  manual order still hears the 503 first (S3-39).
- A review that excludes a `matched` line while its product stays in the order,
  with no `included` line naming it, is refused with 422.
- Weakly supported lines are `needs_review` and add no item.
- The imported lines show each decision and whether the review is current.

## Impact

- API: one route, new response fields, a new 409 on submit; the web ships with it.
- Database: additive migration. Rollback: revert the code; columns can stay.
- Archive `prove-ai-human-decision` before this change (it adds the requirement
  this change modifies).
- Orders already CREDIT_BLOCKED or AWAITING_FINANCE are not rechecked.
- Existing PDF drafts need a review before they can be sent.

## Validations executed

See the pull request: `pnpm verify`, `pnpm test:coverage`, `pnpm build`,
`pnpm test:integration`, `pnpm test:container` and
`openspec validate review-pdf-order-lines --strict`.

## Related artifacts

`openspec/changes/review-pdf-order-lines/` and ADR-0042.

## Usage

`PUT /api/v1/orders/{id}/import-review` with the items shown and one decision per
line. Evaluation: `pnpm triage:lines-eval`.

## Implementation notes

An import still running writes lines without touching the order timestamp; it can
only affect a draft whose items were typed by hand.
