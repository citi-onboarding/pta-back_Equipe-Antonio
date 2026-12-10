## MODIFIED Requirements

### Requirement: Read one order with its history

`GET /api/v1/orders/{id}` SHALL answer the order (`id`, `status`, `customer`, `items`, `totalCents`, `credit`) plus `erpOrderNumber` (the ERP number once the order is SENT, otherwise null), `history`, `isOwner`, `submissionEnabled` and `canReturnToDraft`. Items SHALL be as defined for a draft. `history` SHALL list every status change with `fromStatus` (null for the first), `toStatus`, `changedBy` with exactly `name` and `role`, `changedAt` (ISO 8601 UTC) and `note` (as stored, or null), ordered by date and time ascending and then by the stored entry id. `name` SHALL be the seller code of the user who made the change, or null when that user has none; no e-mail SHALL appear. `credit` SHALL contain `availableCents`, `exceedsCents` and `source`. Available credit SHALL subtract covered unpaid titles and other in-transit orders that are not represented by any title from the selected limit, and excess SHALL be the greater of zero and total minus available. The current order SHALL be excluded from transit. When delivery is enabled, DRAFT, CREDIT_BLOCKED, AWAITING_FINANCE and REJECTED SHALL use the submission's live ERP limit and receivables within five seconds, even when the ERP's seller assignment differs, and report `source: "erp"`. With delivery disabled, for other states, or when an ERP read fails, the API SHALL use synchronized figures and report `source: "synced"`. A failed ERP read SHALL log `ORDER_DETAIL_ERP_FAILED` with only its classification and order ID. Credit SHALL be null and no ERP reads SHALL occur when a SELLER reads an order outside the current portfolio. `canReturnToDraft` SHALL be true for the owning SELLER in CREDIT_BLOCKED or REJECTED, or a SELLER currently holding the customer for SEND_ERROR or SENDING. It SHALL be false otherwise and SHALL require no ERP read to compute. `isOwner` SHALL be a boolean that is true only when the reader is a SELLER who created the order and whose current portfolio, by the seller code read on this request, holds the customer of the order; it SHALL be false for every other reader, including MANAGER and FINANCE. This is the ownership that submitting, retrying and replacing items require, and it SHALL NOT depend on the order status, the customer's eligibility or credit. The answer SHALL carry no identifier or other data of the creator because of `isOwner`. `submissionEnabled` SHALL be a boolean that is true when the server delivers orders to the ERP (`ERP_ORDER_WRITES=on`) and false otherwise, the condition under which submit, retry and the approved send answer 503 because delivery is not configured; it SHALL be the same for every reader and every order, SHALL NOT depend on ownership, status, eligibility or credit, and reading it SHALL NOT call the ERP. No other configuration value SHALL be sent. An order that does not exist or that the reader may not see SHALL be 404 with the same problem; an `id` that is not a UUID SHALL be 400.

#### Scenario: Detail with history

- **GIVEN** an order with a first entry by the seller and two later entries with the same date and time, one by a FINANCE user with a note
- **WHEN** it is read
- **THEN** the history is in order, the first `fromStatus` is null, the names are "Patrícia Lins" with role SELLER and null with role FINANCE, notes are verbatim or null, the items are ordered by product code with subtotals, and the body holds no e-mail

#### Scenario: Manager and finance see the credit position

- **GIVEN** a customer with limit 2,000,000 and 500,000 open
- **WHEN** a MANAGER or FINANCE user reads a seller's order totalling 1,500,001
- **THEN** the answer is 200 with `availableCents` 1,500,000 and `exceedsCents` 1

#### Scenario: Detail of a sent order shows the ERP number

- **WHEN** a DRAFT order is read, and then read again after the ERP accepted it as number 70001
- **THEN** `erpOrderNumber` is null in the first answer and 70001 in the second

#### Scenario: The owner reads the order

- **GIVEN** an order Patrícia created for a customer of her portfolio
- **WHEN** she reads it
- **THEN** the answer is 200 with `isOwner` true

#### Scenario: A seller sees a colleague's order

- **GIVEN** an order Juliana created for Comercial Surubim before it moved to Patrícia
- **WHEN** Patrícia reads it
- **THEN** the answer is 200 with `isOwner` false and a non-null `credit`

#### Scenario: Manager and finance are not owners

- **GIVEN** a seller's order
- **WHEN** a MANAGER and a FINANCE user read it
- **THEN** each answer is 200 with `isOwner` false and a non-null `credit`

#### Scenario: The creator lost the customer

- **GIVEN** an order Juliana created for Comercial Surubim before it moved to Patrícia
- **WHEN** Juliana reads it
- **THEN** the answer is 200 with `isOwner` false and `credit` null

#### Scenario: The seller code of the owner changes between reads

- **GIVEN** Patrícia's own order
- **WHEN** she reads it, reads it after her seller code changed, and reads it after the code was restored
- **THEN** `isOwner` is true, false and true

#### Scenario: Ownership agrees with the writes

- **GIVEN** a draft Juliana created for Comercial Surubim before it moved to Patrícia
- **WHEN** Patrícia and Juliana each read it and then replace its items, submit it and retry it
- **THEN** each read answers `isOwner` false, each write answers 403, and the order, its items and its history stay unchanged
- **AND** an owner whose read of a draft answers `isOwner` true replaces its items with 200

#### Scenario: Ownership does not depend on the state of the order

- **WHEN** the owner reads an order in SENT, one in SEND_ERROR and a draft of a blocked customer
- **THEN** each answer has `isOwner` true
- **AND** the user who created an order, reading it with role MANAGER, gets `isOwner` false

#### Scenario: The detail states that submission is on

- **GIVEN** a server with `ERP_ORDER_WRITES=on`
- **WHEN** the owner, a seller who does not own the order, a MANAGER and a FINANCE user read it
- **THEN** each answer is 200 with `submissionEnabled` true, and detail requests only read the ERP under the credit rule above

#### Scenario: The detail states that submission is off

- **GIVEN** a server with `ERP_ORDER_WRITES=off`, or without the variable
- **WHEN** the owner reads a draft
- **THEN** the answer is 200 with `submissionEnabled` false and `isOwner` true
- **AND** submitting that draft answers 503 and leaves it unchanged

#### Scenario: No creator data

- **WHEN** the owner and a MANAGER read an order
- **THEN** each body has exactly `id`, `status`, `customer`, `items`, `totalCents`, `credit`, `erpOrderNumber`, `history`, `isOwner`, `submissionEnabled` and `canReturnToDraft`, and holds neither the creator's user id nor an e-mail

#### Scenario: Refused readers learn nothing about ownership

- **WHEN** an ADMIN, a SELLER without a seller code, a request without a session and a seller who may not see the order read it
- **THEN** the answers are 403, 403, 401 and 404, none with `isOwner` or `submissionEnabled`

#### Scenario: Detail agrees with submission when synchronized figures disagree

- **WHEN** finance reads an order against an ERP limit of 2,500,000 cents, a covered unpaid title of 500,000 cents and another in-transit order of 2,000,000 cents without a title
- **THEN** the 2,680,000-cent order shows available 0, excess 2,680,000 and `source: "erp"` even when the synchronized figures disagree, and submitting an equivalent order uses the same amounts
- **AND** an unpaid title issued before coverage is excluded, and the in-transit order's own detail excludes itself

#### Scenario: Synchronized fallback and privacy

- **WHEN** the customer read exceeds five seconds, yields 503 or yields 404
- **THEN** detail answers 200 with synchronized figures and one classified fallback log without a body or customer data
- **AND** delivery off, SENDING, SENT and SEND_ERROR use synchronized figures without an ERP call
- **AND** when the customer is outside a seller reader's portfolio, credit is null and the ERP is not called

#### Scenario: Return capability and released credit

- **WHEN** detail is requested for CREDIT_BLOCKED or REJECTED by the owner or for a transferred SEND_ERROR by the current seller
- **THEN** `canReturnToDraft` is true, and it is false for the former owner, MANAGER and FINANCE and for DRAFT or SENT
- **AND** after a SEND_ERROR returns to DRAFT, neither a sibling order's detail nor the finance queue deducts that order as in transit

### Requirement: Safe errors and contract of order reads

Every answer SHALL be validated before being sent. A database failure SHALL be 500 with a generic detail, and neither the body nor the log SHALL carry the database message, a company name, a CNPJ or an e-mail. The published contract SHALL document the list with its four query parameters and statuses 200, 400, 401 and 403, and the detail with `history`, a nullable `credit` and the credit `source` and required booleans `isOwner`, `submissionEnabled` and `canReturnToDraft`, which the list and the bodies of creating and replacing SHALL NOT have.

#### Scenario: Database failure

- **GIVEN** the database fails while reading orders
- **WHEN** the list or one order is requested
- **THEN** the answer is 500 with a generic detail and nothing personal is sent or logged

#### Scenario: Contract

- **WHEN** the contract is generated and when the application serves it
- **THEN** both document the list and the detail as above, and the body of creating and replacing keeps a non-null `credit` and no `history`
- **AND** only the detail has `isOwner` and `submissionEnabled`, as required booleans

#### Scenario: Invalid detail answer

- **WHEN** the detail to be sent lacks `isOwner` or `submissionEnabled`
- **THEN** the answer is 500, and a value not declared in the contract is never sent
