## MODIFIED Requirements

### Requirement: Product matching never chooses blindly

The candidates of a line SHALL be the codes proposed for it that the catalog
search returned during that reading. A proposed code MUST be chosen only when it
is the single candidate, the single best result of a catalog search of the
line's own printed text and that text shares a significant word with its
description; otherwise the line is `needs_review`, keeps that code
only as a suggestion and adds no item. A printed code of the catalog MUST win
only when the printed text shares a significant word with that product's
description (not a number or measure, not the code); otherwise the line is
`needs_review` with no product and no item. No candidate MUST give `not_found`;
two or more MUST give `needs_review` with no product and no item.

#### Scenario: Two candidates

- **WHEN** a line has two candidates
- **THEN** it is `needs_review` with null `productCode` and adds no item

#### Scenario: A code the search never returned

- **WHEN** the only proposed code was not returned by the catalog search
- **THEN** the line is `not_found`

#### Scenario: Unknown printed code with one candidate

- **WHEN** the line prints a code that does not exist and has one candidate
- **THEN** it is `needs_review` with that `productCode` and adds no item

#### Scenario: Inactive product

- **WHEN** the line prints the code of an inactive product
- **THEN** it is `needs_review` and adds no item
- **AND** an inactive product that is only described is never offered by the catalog search

#### Scenario: Printed code of another product

- **WHEN** a line prints "Disjuntor bipolar 20A" and the code of a cable
- **THEN** it is `needs_review` with null `productCode` and adds no item

#### Scenario: Printed code supported by the text

- **WHEN** a line prints a catalog code and a word of that product's description
- **THEN** that product is chosen as before

#### Scenario: Only numbers or the code in common

- **WHEN** the printed text shares with the product only its code, numbers or measures
- **THEN** the line is `needs_review` with null `productCode` and adds no item

#### Scenario: Candidate that is the best result of its own text

- **WHEN** the single candidate is the single best catalog result for the printed
  text and shares a significant word with it
- **THEN** it is chosen

#### Scenario: Best result by a connector or a number only

- **WHEN** the single best candidate shares only a connector or a number with the
  printed text
- **THEN** the line is `needs_review` with that `productCode` and adds no item

#### Scenario: Candidate from another line's search

- **WHEN** the single candidate is not the single best result for the printed text,
  because it ties or came from another line
- **THEN** the line is `needs_review` with that `productCode` and adds no item

## ADDED Requirements

### Requirement: The seller reviews every imported line

`PUT /api/v1/orders/{id}/import-review` SHALL accept, from the SELLER who owns the
DRAFT, the items the screen showed (`productCode`, `quantity`) and exactly one
decision per imported line: `included` with a product that is in the order, or
`excluded` with no product. A line the AI matched put its product in the order,
so it MUST NOT be `excluded` while that product is still in the order and no
`included` line names it. It SHALL store the decision of each line, the user,
the time and a digest of the order items, replacing an earlier review, and answer
the imported lines. Nothing MUST be stored when the request is refused.

#### Scenario: Review stored

- **WHEN** the seller sends one decision per line with the current items
- **THEN** the answer is 200, each line has its decision and the review is current

#### Scenario: Missing, repeated or unknown line

- **WHEN** a line is missing, repeated or does not exist
- **THEN** the answer is 422 and nothing is stored

#### Scenario: Included product outside the order

- **WHEN** an `included` line names a product that is not in the order items
- **THEN** the answer is 422 and nothing is stored

#### Scenario: Excluded line whose item stays

- **WHEN** a `matched` line is `excluded`, its product is still in the order and
  no `included` line names it
- **THEN** the answer is 422 and nothing is stored
- **WHEN** the item is taken out of the order and the same decisions are sent
  with the current items
- **THEN** the review is stored

#### Scenario: Items changed since the screen read them

- **WHEN** the items sent are not the current items, for example quantity 5 where
  the order now has 500
- **THEN** the answer is 409 `import-review-stale-items` and nothing is stored

#### Scenario: Reviewed again

- **WHEN** the seller sends a new review after changing the items
- **THEN** the new decisions and digest replace the old ones

#### Scenario: Refused callers and states

- **WHEN** there is no session, the role is not SELLER, the order is unreadable or
  not the seller's own, it is not DRAFT, it has no imported lines, or the body is
  malformed
- **THEN** the answer is 401, 403, 404, 403, 409 `order-not-draft`, 404 or 400
  respectively

#### Scenario: Printed text expired

- **WHEN** the source PDF expired
- **THEN** the lines can still be reviewed

#### Scenario: Log without document content

- **WHEN** a review is stored
- **THEN** one log line records identifiers and the line count, never printed text

### Requirement: The imported lines show the review

The imported lines read SHALL answer each line's `decision` and
`decidedProductCode` (null before a review) and `review` with its time and
whether it matches the current items, or null when there is none.

#### Scenario: Before and after a review

- **WHEN** the lines are read before a review
- **THEN** `review` and every decision are null
- **WHEN** they are read after the items changed
- **THEN** `review.current` is false

### Requirement: Local evaluation of recorded readings

A command SHALL compare recorded extraction answers with a human answer sheet and
report, per document, correct lines, product, quantity and unit, printed excerpt,
human corrections, time, calls and cost. It MUST NOT call the model and MUST NOT
print document text.

#### Scenario: Report

- **WHEN** the command runs on a valid answer sheet and recorded answers
- **THEN** it prints counts per document and no printed text

#### Scenario: Invalid files

- **WHEN** a required field is missing
- **THEN** it refuses with an error and prints no report
