## MODIFIED Requirements

### Requirement: Authorized draft submission

`POST /api/v1/orders/{id}/submit` SHALL accept a UUID and an optional body with only the optional booleans `confirmPrices` and `reviewConfirmed`. The caller SHALL be an authenticated SELLER who owns the DRAFT and whose seller code matches the current local portfolio and the live ERP customer assignment. Rejected requests SHALL never reach the sender. A seller SHALL submit at most 10 orders per minute; the 11th attempt within the minute SHALL receive 429 Problem Details before any ERP read, and other users SHALL not be affected.

#### Scenario: Refuse invalid or unauthorized submission before financial reads

- **WHEN** an authorized seller supplies an invalid UUID, non-boolean confirmation or a price, total or discount, or a caller lacks a session, the role, ownership, a seller code (missing, empty or only spaces) or current local portfolio membership
- **THEN** the API returns 400 for malformed input, 401 for no session or 403 for insufficient access, with no ERP read or mutation
- **AND** a missing order returns 404, a SENDING order returns the order-being-sent 409, any other non-DRAFT order returns the existing order-not-draft 409, and an empty draft or a missing or inactive current product returns 422 before any ERP read

#### Scenario: Refuse a seller reassigned in the ERP

- **WHEN** a locally authorized seller submits a draft and the live ERP customer belongs to a different seller
- **THEN** the API returns 403 without changing the draft or calling the sender

#### Scenario: Limit submissions per user

- **WHEN** a seller sends an 11th submission within one minute
- **THEN** the API returns 429 Problem Details without reading the ERP or changing the order
- **AND** another seller can still submit in the same minute

## ADDED Requirements

### Requirement: Review confirmation before sending

An order needs review when any of its items is marked for review, when the product of an item is sold by the metre today, or when the order has a line read from a PDF whose status is not `matched`. A submission of such an order without `reviewConfirmed: true` SHALL answer 422 Problem Details of type `order-review-required` with the detail `Confira as linhas marcadas para revisão antes de enviar.`, before any ERP read, and MUST leave the order in DRAFT with nothing recorded. The confirmation is not stored. An order that needs no review SHALL be submitted as before. Authorization is checked first, and when order submission is turned off the answer SHALL be the submission-unavailable 503 before the review check.

#### Scenario: PDF draft with a metre line

- **WHEN** the seller submits, without the confirmation or with `reviewConfirmed: false`, a draft made from a PDF that has a metre line marked for review
- **THEN** the answer is 422 `order-review-required`, no ERP request is made and the order stays DRAFT.

#### Scenario: Confirmed review

- **WHEN** the seller submits the same order with `reviewConfirmed: true`
- **THEN** the submission continues and the order is sent once.

#### Scenario: Each reason alone

- **WHEN** the order has only a hand-typed metre item, only a `not_found` PDF line, only a repeated PDF product, or an item whose product became sold by the metre after drafting
- **THEN** the unconfirmed submission answers 422 `order-review-required`.

#### Scenario: Changed prices

- **WHEN** an order that needs review also has changed prices
- **THEN** the seller needs both `confirmPrices` with the current quote and `reviewConfirmed`.

#### Scenario: Not the seller's order

- **WHEN** a seller who cannot read the order, or reads it without having created it, submits it without the confirmation
- **THEN** the answer is 404 or 403 respectively, never 422.

#### Scenario: Sending turned off

- **WHEN** order submission is turned off and the seller submits, without the confirmation, an order that needs review
- **THEN** the answer is the submission-unavailable 503, never 422, and the order stays DRAFT.
