## Why

A draft made from a PDF can reach the ERP without any record that a person
checked it (RN-10). The confirmation added by S3-39 is not stored, and a line the
model "matched" is never shown. A printed code that exists in the catalog is
accepted even when the printed description is of another product.

## What Changes

- `PUT /api/v1/orders/{id}/import-review` stores one decision per PDF line
  (`included` with a product that is in the order, or `excluded`), with the
  seller, the time and a digest of the reviewed items.
- **BREAKING** An order with PDF lines is submitted only with a current stored
  review: 409 `import-review-required` otherwise, before any ERP read. The S3-39
  `reviewConfirmed` field no longer applies to these orders; it stays for orders
  without PDF lines.
- A line is `matched` only with evidence of its own printed text: a proposed code
  must be the single best catalog result for that text and share a significant word
  with its product description, and a printed code must
  share such a word too. Otherwise it is `needs_review` and
  adds no item.
- The imported-lines read shows the decisions and whether the review is current.
- A local command compares recorded readings with a human answer sheet, without
  calling the model.

Out of scope: contracts, metre-to-roll conversion, changing manual orders,
rechecking orders already CREDIT_BLOCKED or AWAITING_FINANCE, any paid
evaluation run.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `order-pdf-draft`: line matching needs evidence; lines are reviewed and stored.
- `order-submission`: orders with PDF lines need a current stored review.

## Impact

API: one new route, new response fields, a new 409 type on submit and on the
review. Database: one additive migration (new table, two nullable columns).
Security: closes the path from an AI-read draft to the ERP without a recorded
human decision. Observability: one log line per stored review with identifiers
and counts only. Documentation: ADR-0038, which replaces ADR-0037 for orders
with PDF lines. The web must be released together.
