# order-tracking Specification

## Purpose

Let sellers, managers and finance users follow the portal's orders: list them newest first with filters, and read one with its items and status history, each user seeing only what the role allows.

## Requirements

### Requirement: Order visibility by role

A SELLER SHALL see exactly the orders that the seller created plus the orders of customers whose current seller code equals the seller code of the user, which is read on every request. MANAGER and FINANCE SHALL see every order. ADMIN SHALL receive 403, a SELLER whose seller code is null or empty SHALL receive 403 (also for an order that user created and for an unknown id), and a request without a session SHALL receive 401. The same rule SHALL apply to the list and to reading one order.

#### Scenario: Customer transferred between sellers

- **GIVEN** the customer Comercial Surubim with an order created by Juliana, then moved to Patrícia, and an order Patrícia created after the move
- **WHEN** each of them lists and reads orders
- **THEN** Patrícia sees both and reads Juliana's with a credit position
- **AND** Juliana sees only her own, reads it with `credit` null, receives 404 for Patrícia's, and still receives 403 when replacing the items of her own

#### Scenario: Order of a customer that was never in the portfolio

- **GIVEN** an order Patrícia created for a customer that was never Juliana's
- **WHEN** Juliana lists orders and reads that order by id
- **THEN** the order is not listed and reading it is 404 with the same title and detail as an unknown id, without any receivable of the customer being read

#### Scenario: Roles that may not read orders

- **WHEN** an ADMIN lists or reads orders, even with an invalid filter or id
- **THEN** each answer is 403
- **AND** a SELLER without a seller code receives 403 on the list, on an order that user created and on an unknown id, and a request without a session receives 401

#### Scenario: Empty seller code

- **GIVEN** a SELLER with an empty seller code and a customer with an empty seller code
- **WHEN** this seller lists orders without a seller filter or asks for a visible order by its valid id
- **THEN** each answer is 403

#### Scenario: The seller code changes between requests

- **WHEN** the seller code of a signed-in seller changes between two requests
- **THEN** the second list and reading follow the new portfolio, while the orders the user created stay visible

### Requirement: List orders

`GET /api/v1/orders` SHALL answer `{ orders, page, totalPages }`, where each order has exactly `id`, `customer` with `code` and `companyName`, `seller` (the seller stored when the order was created), `createdAt` (ISO 8601 UTC), `totalCents` (integer cents), `status` and `erpOrderNumber` (integer or null). Orders SHALL be listed by `createdAt` descending, then `id` descending. A page SHALL hold at most 20 orders; `page` SHALL be an integer from 1 to 100,000, default 1; `totalPages` SHALL be the number of visible and filtered orders divided by 20, rounded up, and 0 when none matches. Within each response, the page and its total SHALL reflect the same set of visible and filtered orders. A page past the end SHALL be 200 with an empty list and the real `totalPages`.

#### Scenario: Seller lists the orders

- **GIVEN** a SENT order of Patrícia for Construtora Maracatu with ERP number 70001 and a newer AWAITING_FINANCE order for Elétrica Suape without ERP number
- **WHEN** Patrícia lists orders
- **THEN** the answer is 200 with exactly those two, newest first, with ERP numbers 70001 and null, `page` 1 and `totalPages` 1

#### Scenario: Stored values are returned

- **GIVEN** an order stored with seller Juliana whose customer is now Patrícia's
- **WHEN** it is listed
- **THEN** `seller` is "Juliana Freitas", `createdAt` is the stored instant in ISO 8601 UTC, `totalCents` the stored integer and `erpOrderNumber` null

#### Scenario: Pagination

- **WHEN** 0, 20 and 21 orders are visible, several with the same `createdAt`
- **THEN** `totalPages` is 0, 1 and 2, page 1 of 21 has 20 orders and page 2 the remaining oldest one, no order is repeated or missing, and equal dates are ordered by id descending
- **AND** page 3 is empty with `totalPages` 2, and for a SELLER the orders the seller may not see do not count

#### Scenario: The matching orders change during a request

- **GIVEN** a page and its total are requested from the order list
- **WHEN** a concurrent change adds or removes a matching order while the response is being calculated
- **THEN** the returned page and `totalPages` both reflect one consistent set of matching orders

### Requirement: Filter the order list

The list SHALL accept `customer` (exact ERP customer code, 1 to 64 characters), `status` (one of the eight order statuses) and `seller` (exact stored seller of the order, 1 to 100 characters). Filters SHALL combine with AND and SHALL never widen visibility. A SELLER sending `seller` SHALL receive 400. An empty, repeated or out-of-range value, an unknown status or an invalid `page` SHALL receive 400 with the list of errors. Undeclared query keys SHALL be ignored.

#### Scenario: Manager and finance filter by seller

- **GIVEN** orders of both sellers, including a draft Juliana created for Comercial Surubim before it moved to Patrícia
- **WHEN** a MANAGER or FINANCE user lists with `seller=Juliana Freitas`
- **THEN** only the orders whose stored seller is Juliana are listed, including that old one

#### Scenario: Filters combine and never widen visibility

- **WHEN** orders are filtered by `customer`, by `status` and by both
- **THEN** only the visible orders matching every filter are listed
- **AND** a SELLER filtering a customer with only orders the seller may not see receives 200 with no orders and `totalPages` 0

#### Scenario: Seller may not filter by seller

- **WHEN** a SELLER lists with `seller`, even with the own seller code
- **THEN** the answer is 400

#### Scenario: Invalid filters

- **WHEN** a MANAGER sends `status=ENVIADO`, `status=sent`, a repeated `status`, `page` 0, -1, 1.5, `abc` or 100001, an empty or 65-character `customer`, or an empty or 101-character `seller`
- **THEN** each answer is 400 with `errors`
- **AND** `page=100000` and a 64-character `customer` are 200 with an empty list

### Requirement: Read one order with its history

`GET /api/v1/orders/{id}` SHALL answer the order (`id`, `status`, `customer`, `items`, `totalCents`, `credit`) plus `erpOrderNumber` (the ERP number once the order is SENT, otherwise null), `history`, `isOwner` and `submissionEnabled`. Items SHALL be as defined for a draft. `history` SHALL list every status change with `fromStatus` (null for the first), `toStatus`, `changedBy` with exactly `name` and `role`, `changedAt` (ISO 8601 UTC) and `note` (as stored, or null), ordered by date and time ascending and then by the stored entry id. `name` SHALL be the seller code of the user who made the change, or null when that user has none; no e-mail SHALL appear. `credit` SHALL be the customer's current credit position, and SHALL be null when the reader is a SELLER and the customer is outside the seller's current portfolio. `isOwner` SHALL be a boolean that is true only when the reader is a SELLER who created the order and whose current portfolio, by the seller code read on this request, holds the customer of the order; it SHALL be false for every other reader, including MANAGER and FINANCE. This is the ownership that submitting, retrying and replacing items require, and it SHALL NOT depend on the order status, the customer's eligibility or credit. The answer SHALL carry no identifier or other data of the creator because of `isOwner`. `submissionEnabled` SHALL be a boolean that is true when the server delivers orders to the ERP (`ERP_ORDER_WRITES=on`) and false otherwise, the condition under which submit, retry and the approved send answer 503 because delivery is not configured; it SHALL be the same for every reader and every order, SHALL NOT depend on ownership, status, eligibility or credit, and reading it SHALL NOT call the ERP. No other configuration value SHALL be sent. An order that does not exist or that the reader may not see SHALL be 404 with the same problem; an `id` that is not a UUID SHALL be 400.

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
- **THEN** each answer is 200 with `submissionEnabled` true, and no ERP request is made by the reads

#### Scenario: The detail states that submission is off

- **GIVEN** a server with `ERP_ORDER_WRITES=off`, or without the variable
- **WHEN** the owner reads a draft
- **THEN** the answer is 200 with `submissionEnabled` false and `isOwner` true
- **AND** submitting that draft answers 503 and leaves it unchanged

#### Scenario: No creator data

- **WHEN** the owner and a MANAGER read an order
- **THEN** each body has exactly `id`, `status`, `customer`, `items`, `totalCents`, `credit`, `erpOrderNumber`, `history`, `isOwner` and `submissionEnabled`, and holds neither the creator's user id nor an e-mail

#### Scenario: Refused readers learn nothing about ownership

- **WHEN** an ADMIN, a SELLER without a seller code, a request without a session and a seller who may not see the order read it
- **THEN** the answers are 403, 403, 401 and 404, none with `isOwner` or `submissionEnabled`

### Requirement: Safe errors and contract of order reads

Every answer SHALL be validated before being sent. A database failure SHALL be 500 with a generic detail, and neither the body nor the log SHALL carry the database message, a company name, a CNPJ or an e-mail. The published contract SHALL document the list with its four query parameters and statuses 200, 400, 401 and 403, and the detail with `history`, a nullable `credit` and the required booleans `isOwner` and `submissionEnabled`, which the list and the bodies of creating and replacing SHALL NOT have.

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
