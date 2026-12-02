## Purpose

Allow a seller to submit an owned draft only after the portal verifies current ERP eligibility and credit, obtains consent for changed prices, and records the handoff.

## ADDED Requirements

### Requirement: Authorized draft submission

`POST /api/v1/orders/{id}/submit` SHALL accept a UUID and an optional body with only the optional boolean `confirmPrices`. The caller SHALL be an authenticated SELLER who owns the DRAFT and whose seller code matches the current local portfolio and the live ERP customer assignment. Rejected requests SHALL never reach the sender.

#### Scenario: Refuse invalid or unauthorized submission before financial reads

- **WHEN** an authorized seller supplies an invalid UUID, non-boolean confirmation or a price, total or discount, or a caller lacks a session, the role, ownership, a seller code or current local portfolio membership
- **THEN** the API returns 400 for malformed input, 401 for no session or 403 for insufficient access, with no ERP read or mutation
- **AND** a missing order returns 404, a non-DRAFT order returns the existing order-not-draft 409, and an empty draft or a missing or inactive current product returns 422 before any ERP read

#### Scenario: Refuse a seller reassigned in the ERP

- **WHEN** a locally authorized seller submits a draft and the live ERP customer belongs to a different seller
- **THEN** the API returns 403 without changing the draft or calling the sender

### Requirement: Live ERP credit and eligibility

An eligible submission SHALL use the current ERP customer and one filtered page of its titles issued on or after 2026-10-01. The system SHALL establish that the page is complete and the records identify the requested customer. The credit available in integer cents SHALL equal the live credit limit minus unpaid titles in coverage. Payment date identifies a paid title and unpaid titles due before today in Recife SHALL count as overdue. The two logical reads SHALL share one deadline and each MAY retry at most once under the existing ERP policy for 429 and 503.

#### Scenario: Use live data and count only covered unpaid titles

- **WHEN** the ERP returns an active customer with credit of 5,000,000 cents and 3,000,000 cents in unpaid, non-overdue titles, while local credit data disagrees
- **THEN** the submission decision uses 2,000,000 cents as the available credit
- **AND** an empty complete titles page leaves the full limit available
- **AND** a covered title due today in Recife is open, a covered unpaid title due yesterday is overdue, and paid or pre-window titles contribute neither balance nor delinquency

#### Scenario: Refuse without reliable financial evidence

- **WHEN** a read is unavailable, exhausts its deadline, returns a missing customer, invalid data, an inconsistent identity or a titles page whose completeness cannot be established, including repeated title identifiers
- **THEN** the API returns a generic 503 and keeps the order in DRAFT with its items and history intact and no sender call
- **AND** it never requests a second page or uses local financial data as a fallback
- **AND** the client attempts only eligible retries within the budget, and responses and logs exclude the ERP key and payload

### Requirement: Explicit acknowledgement of the current price quote

The API SHALL derive all quantities from the stored draft and recompute the total in integer cents from the current synchronized ERP list prices. An overflowing total SHALL be refused with 422. Changed prices SHALL produce a distinct `prices_changed` 409 with `items` containing `productCode`, `oldUnitPriceCents` and `newUnitPriceCents`, `newTotalCents` and the `Order-Price-Quote` response header. A valid acknowledgement requires `confirmPrices: true` with the same current server-issued quote for that seller and draft. The API SHALL check financial data and pricing again on confirmation.

#### Scenario: Require consent before evaluating a changed total for handoff

- **WHEN** P00012 changes from 1,890 to 1,940 cents and the seller submits without acknowledging the current quote
- **THEN** the 409 displays the change and new total before a credit block would be booked, keeping DRAFT, stored prices and history intact
- **AND** a missing, malformed, cross-order, cross-seller or stale quote cannot authorize changed prices

#### Scenario: Requote after a further price change

- **WHEN** the seller returns a previously shown quote after a further price change, including a reversion to the draft price
- **THEN** the API returns a fresh 409 quote with the current total, even if the current change list is empty
- **AND** with a matching acknowledgement the decision uses the recalculated total and fresh eligibility, and any resulting transition stores the exact accepted prices

### Requirement: Reasoned blocks and audited handoff

The API SHALL return a distinct blocked 409 with all applicable reasons selected from `CREDIT_LIMIT`, `OVERDUE_RECEIVABLES`, `CUSTOMER_INACTIVE` and `CUSTOMER_BLOCKED`, plus `credit` with `availableCents`, `totalCents` and `exceedsCents`. Excess equals the greater of zero and total minus available credit. Every CREDIT_LIMIT block SHALL transition to CREDIT_BLOCKED and record all reasons and the credit snapshot for financial eligibility checks. Other blocks SHALL retain DRAFT. Eligible submissions SHALL transition to SENDING and return 202 with `{ "status": "SENDING" }` after the sender acknowledges the committed snapshot. Each transition SHALL be atomic with any repricing and an audit entry that records the previous and new state, actor and time.

#### Scenario: Check the exact credit boundary and retain all reasons

- **WHEN** an otherwise eligible seller submits against 2,500,000 cents of available credit
- **THEN** 2,500,000 cents passes and 2,500,001 cents produces CREDIT_LIMIT with one cent of excess
- **AND** an inactive or blocked customer or an overdue receivable blocks even with sufficient credit
- **AND** combining any of these reasons with CREDIT_LIMIT stores CREDIT_BLOCKED and the combined reasons, so finance can distinguish a limit-only block

#### Scenario: Save before handoff and refuse conflicting transitions

- **WHEN** a qualified draft is submitted with stable or acknowledged prices
- **THEN** the committed SENDING order and one new audit entry exist before the single handoff, which uses the exact persisted items and total
- **AND** a failed history write rolls back the state, price and total changes
- **AND** overlapping submissions cannot both hand off, and changes to the reviewed draft, active prices or portfolio cannot authorize an obsolete snapshot

#### Scenario: Tell a stale snapshot apart from an order that left DRAFT

- **WHEN** a draft or its pricing changes during the live ERP checks while the order stays in DRAFT
- **THEN** the API returns an `order-submission-stale` 409 and leaves the resulting draft available for a new submission and any required price preview
- **AND** this response leaves history unchanged, calls no sender and starts no additional ERP reads
- **AND** when the order already left DRAFT, the API returns the existing `order-not-draft` 409
- **AND** the check also applies before returning a price preview or an eligibility block without a transition

#### Scenario: Distinguish an unavailable sender from a post-commit failure

- **WHEN** the sender is unavailable before the transition
- **THEN** the API returns 503 and preserves DRAFT
- **AND** an unexpected failure after commit but before acknowledgement returns a generic 500, preserves SENDING and its history, and does not retry delivery

### Requirement: Published submission contract

The generated OpenAPI contract SHALL describe the authenticated submission route, UUID, optional body, quote headers, 202, distinct RFC 9457 problems and error extensions. The response quote header SHALL be readable by an allowed browser origin. The API SHALL validate the success and error payloads before serialization.

#### Scenario: Browser and API client observe the same contract

- **WHEN** an allowed browser origin receives a price conflict and reads the published API contract
- **THEN** it can read and return `Order-Price-Quote`, distinguish price, blocked, stale snapshot and non-DRAFT conflicts, and submit without providing monetary values

#### Scenario: Document unreadable bodies

- **WHEN** the app receives malformed JSON, a body above the size limit, an unsupported charset or an unsupported content encoding on the submit route
- **THEN** the response and published contract agree on the safe Problem Details responses (400, 413 or 415), including a 400 without field validation errors for malformed JSON

#### Scenario: Reject a body with unsupported media

- **WHEN** the submission carries a body with a media type other than application/json
- **THEN** the API returns 415 Problem Details before any ERP read, order mutation or sender call
- **AND** a request without a body is still accepted for validation
