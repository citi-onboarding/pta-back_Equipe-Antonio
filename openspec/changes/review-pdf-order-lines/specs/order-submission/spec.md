## MODIFIED Requirements

### Requirement: Review confirmation before sending

An order with lines read from a PDF is covered by "A stored review before sending
a PDF order". Any other order needs review when one of its items is marked for
review or the product of an item is sold by the metre today. A submission of such
an order without `reviewConfirmed: true` SHALL answer 422 Problem Details of type
`order-review-required` with the detail `Confira as linhas marcadas para revisão
antes de enviar.`, before any ERP read, and MUST leave the order in DRAFT with
nothing recorded. The confirmation is not stored. An order that needs no review
SHALL be submitted as before. Authorization is checked first, and when order
submission is turned off the answer SHALL be the submission-unavailable 503
before the review check.

#### Scenario: Hand-typed metre item

- **WHEN** the seller submits a manual order with a metre item without confirmation
- **THEN** the answer is 422 `order-review-required`
- **WHEN** it is sent with `reviewConfirmed: true`
- **THEN** the submission continues

#### Scenario: Changed prices

- **WHEN** a manual order that needs review also has changed prices
- **THEN** the seller needs both `confirmPrices` with the current quote and
  `reviewConfirmed`

#### Scenario: Sending turned off

- **WHEN** order submission is turned off and the seller submits, without the
  confirmation, a manual order that needs review
- **THEN** the answer is the submission-unavailable 503, never 422, and the
  order stays DRAFT

#### Scenario: Manual order with nothing to review

- **WHEN** a manual order has nothing to review
- **THEN** it is submitted as before

#### Scenario: Not the seller's order

- **WHEN** a seller who cannot read the order, or reads it without having created
  it, submits it
- **THEN** the answer is 404 or 403, never 422 or 409 about the review

## ADDED Requirements

### Requirement: A stored review before sending a PDF order

A submission of an order with lines read from a PDF SHALL answer 409 Problem
Details of type `import-review-required` when there is no stored review
(`reason: missing`) or its digest differs from the current items
(`reason: stale`), before any ERP read, leaving the order in DRAFT with nothing
recorded. A current review makes `reviewConfirmed` unnecessary. Authorization and
the draft state are checked first. The stored review outlives the submission
switch, so when order submission is turned off a PDF order without a current
review SHALL answer this 409, and one with a current review the
submission-unavailable 503.

#### Scenario: Never reviewed, through the API

- **WHEN** a PDF draft is submitted directly, with or without `reviewConfirmed`,
  including one whose document carried instructions to approve or send
- **THEN** the answer is 409 `import-review-required` with `reason: missing`, no
  ERP request is made and the order stays DRAFT

#### Scenario: Items changed after the review

- **WHEN** a reviewed order has a quantity changed and is submitted
- **THEN** the answer is 409 with `reason: stale`
- **WHEN** it is reviewed again and submitted
- **THEN** it is sent once

#### Scenario: Sending turned off

- **WHEN** order submission is turned off and the seller submits a PDF draft
  without a current review
- **THEN** the answer is 409 `import-review-required` and the order stays DRAFT
- **WHEN** the draft has a current review and is submitted with sending still off
- **THEN** the answer is the submission-unavailable 503 and the order stays DRAFT

#### Scenario: Back to draft

- **WHEN** an order returns to DRAFT with the same items
- **THEN** the review is still current

#### Scenario: Review and item change at the same time

- **WHEN** a review and an item change run concurrently
- **THEN** a stored review always matches items that existed together
