# order-submission Specification

## Purpose

Allow a seller to submit an owned draft only after the portal verifies current ERP eligibility and credit, obtains consent for changed prices, and records the handoff.

## Requirements

### Requirement: Authorized draft submission

`POST /api/v1/orders/{id}/submit` SHALL accept a UUID and an optional body with only the optional boolean `confirmPrices`. The caller SHALL be an authenticated SELLER who owns the DRAFT and whose seller code matches the current local portfolio and the live ERP customer assignment. Rejected requests SHALL never reach the sender. A seller SHALL submit at most 10 orders per minute; the 11th attempt within the minute SHALL receive 429 Problem Details before any ERP read, and other users SHALL not be affected.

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

### Requirement: Live ERP credit and eligibility

An eligible submission SHALL use the current ERP customer and its titles issued on or after 2026-10-01, read with `tamanho=50` in at most 3 pages. A submission SHALL make at most 4 ERP reads (the customer and up to 3 title pages), each of which MAY retry at most once under the existing ERP policy for 429 and 503, all within one 15-second deadline. The system SHALL establish that the pages are complete and the records identify the requested customer: each page carries the requested number, every page reports the same `total` and `totalPaginas`, every page but the last holds exactly 50 titles, no title number repeats and the pages add up to `total`. The credit available in integer cents SHALL equal the live credit limit minus unpaid titles in coverage minus the orders in transit. An order in transit is another order of the same customer in SENDING, SENT, APPROVED or SEND_ERROR whose ERP order number is empty or is not the `pedidoErp` of any title read. Payment date identifies a paid title and unpaid titles due before today in Recife SHALL count as overdue. The decision SHALL be taken inside the database transaction, after the customer row is locked with `FOR NO KEY UPDATE` and the orders in transit are summed by a separate statement, so that two submissions of the same customer run one after the other.

#### Scenario: Use live data and count only covered unpaid titles

- **WHEN** the ERP returns an active customer with credit of 5,000,000 cents and 3,000,000 cents in unpaid, non-overdue titles, while local credit data disagrees
- **THEN** the submission decision uses 2,000,000 cents as the available credit
- **AND** an empty complete titles page leaves the full limit available
- **AND** a covered title due today in Recife is open, a covered unpaid title due yesterday is overdue, and paid or pre-window titles contribute neither balance nor delinquency

#### Scenario: Read up to three title pages

- **WHEN** the customer has 53 titles in coverage
- **THEN** the client reads page 1 with 50 titles and page 2 with 3 titles, both with `tamanho=50`, and decides with all 53
- **AND** a fourth page (more than 150 titles) returns 503 without deciding and keeps DRAFT

#### Scenario: Discount the orders already handed off

- **WHEN** two drafts of 1,500,000 cents for the same customer are submitted one after the other against 2,500,000 cents of live available credit
- **THEN** the first is accepted and the second returns the CREDIT_LIMIT 409 with 1,000,000 cents available
- **AND** when both are submitted at the same time, exactly one is accepted
- **AND** a SENT order whose ERP order number appears as `pedidoErp` of a title read is not counted twice, a SEND_ERROR order is counted, a CREDIT_BLOCKED order is not counted and an order of another customer does not change the result
- **AND** the discount also applies to a 409 that records nothing

#### Scenario: Customer missing in the ERP

- **WHEN** the ERP answers 404 for the customer of the draft
- **THEN** the API returns the blocked 409 with reasons `["CUSTOMER_NOT_FOUND"]` and `credit: null`, keeps DRAFT and calls no sender

#### Scenario: Refuse without reliable financial evidence

- **WHEN** a read is unavailable, exhausts its 15-second deadline (including a `Retry-After` that does not fit in it), returns invalid data, an inconsistent identity or title pages whose completeness cannot be established, including repeated title identifiers
- **THEN** the API returns a generic 503 and keeps the order in DRAFT with its items and history intact and no sender call
- **AND** it never requests a fourth page or uses local financial data as a fallback
- **AND** the client attempts only eligible retries within the budget, and responses and logs exclude the ERP key and payload
- **AND** the warning log names the order, the failed read (customer or titles and the page), the failure kind and the HTTP status
- **AND** an error that is not an ERP failure is not hidden as a 503: it returns the generic 500 and is logged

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

The API SHALL return a distinct blocked 409 with all applicable reasons selected from `CREDIT_LIMIT`, `OVERDUE_RECEIVABLES`, `CUSTOMER_INACTIVE` and `CUSTOMER_BLOCKED`, plus `credit` with `availableCents`, `totalCents` and `exceedsCents`; a customer missing in the ERP returns only `CUSTOMER_NOT_FOUND` with `credit: null`. Excess equals the greater of zero and total minus available credit. Only a block whose single reason is `CREDIT_LIMIT` SHALL transition to CREDIT_BLOCKED. Any other set of reasons, with or without `CREDIT_LIMIT`, SHALL retain DRAFT and record nothing. A block that records nothing SHALL be returned before a price preview; a price preview SHALL be returned before a CREDIT_BLOCKED transition. Status notes never carry credit figures: system transitions store no note. Eligible submissions SHALL transition to SENDING, deliver the committed snapshot under the order-delivery rules and answer with the final outcome: 200 `{ "status": "SENT", "erpOrderNumber": n, "valuesChanged": b }`, 422 `order-refused-by-erp` or 503 `order-send-failed`. Each transition SHALL be atomic with any repricing and an audit entry that records the previous and new state, actor and time.

#### Scenario: Check the exact credit boundary and retain all reasons

- **WHEN** an otherwise eligible seller submits against 2,500,000 cents of available credit
- **THEN** 2,500,000 cents passes and 2,500,001 cents produces CREDIT_LIMIT with one cent of excess
- **AND** an inactive or blocked customer or an overdue receivable blocks even with sufficient credit
- **AND** combining any of these reasons with CREDIT_LIMIT keeps DRAFT, records nothing and returns all the reasons, so every CREDIT_BLOCKED order is a limit-only block
- **AND** the CREDIT_BLOCKED history entry has a null note

#### Scenario: Block before asking for price consent

- **WHEN** an inactive customer's draft has a changed price
- **THEN** the API returns the blocked 409 directly, without a price preview or quote header, after one round of ERP reads

#### Scenario: Save before handoff and refuse conflicting transitions

- **WHEN** a qualified draft is submitted with stable or acknowledged prices
- **THEN** the committed SENDING order and one new audit entry exist before the single handoff, which uses the exact persisted items and total
- **AND** a failed history write rolls back the state, price and total changes
- **AND** overlapping submissions cannot both hand off, and changes to the reviewed draft, active prices or portfolio cannot authorize an obsolete snapshot

#### Scenario: Tell a stale snapshot apart from an order that left DRAFT

- **WHEN** a draft or its pricing changes during the live ERP checks while the order stays in DRAFT
- **THEN** the API returns an `order-submission-stale` 409 and leaves the resulting draft available for a new submission and any required price preview
- **AND** this response leaves history unchanged, calls no sender and starts no additional ERP reads
- **AND** when the order is already SENDING, including when another submission won the race, the API returns the `order-being-sent` 409
- **AND** when the order left DRAFT for any other state, the API returns the existing `order-not-draft` 409
- **AND** the check also applies before returning a price preview or an eligibility block without a transition

#### Scenario: Distinguish an unavailable sender from a post-commit failure

- **WHEN** the sender is unavailable before the transition
- **THEN** the API returns 503 and preserves DRAFT
- **AND** a delivery failure after commit stores SEND_ERROR with a SENDING to SEND_ERROR history entry by the submitting user and a null note, returns the 503 `order-send-failed` problem and posts no second order in that request
- **AND** the history entry is written only if the update changed the order, so a sender that changed the status before failing leaves no false entry
- **AND** if SEND_ERROR cannot be stored, the failure is logged and the order stays SENDING until a retry takes it over

### Requirement: Published submission contract

The generated OpenAPI contract SHALL describe the authenticated submission and retry routes, UUID, optional body, quote headers, the 200 SENT body, distinct RFC 9457 problems and error extensions, and no 202. The response quote header SHALL be readable by an allowed browser origin. The API SHALL validate the success and error payloads before serialization.

#### Scenario: Browser and API client observe the same contract

- **WHEN** an allowed browser origin receives a price conflict and reads the published API contract
- **THEN** it can read and return `Order-Price-Quote`, distinguish price, blocked, stale snapshot, non-DRAFT, being-sent and not-retryable conflicts, read the 429, the `order-refused-by-erp` 422 and the `order-send-failed` 503, and submit without providing monetary values
- **AND** the contract describes the CUSTOMER_NOT_FOUND block with `credit: null` as its own member of the 409 union

#### Scenario: Document unreadable bodies

- **WHEN** the app receives malformed JSON, a body above the size limit, an unsupported charset or an unsupported content encoding on the submit route
- **THEN** the response and published contract agree on the safe Problem Details responses (400, 413 or 415), including a 400 without field validation errors for malformed JSON

#### Scenario: Reject a body with unsupported media

- **WHEN** the submission carries a body with a media type other than application/json
- **THEN** the API returns 415 Problem Details before any ERP read, order mutation or sender call
- **AND** a request without a body is still accepted for validation
