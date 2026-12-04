# order-draft Specification

## Purpose

Let a seller build an order in the portal: create a draft for a customer of the own portfolio, replace its items with ERP list prices read on the server, and read it back with the total and the credit position, keeping a status history that already knows every order state.

## Requirements

### Requirement: Order states and history storage

The system SHALL store orders, their items and their status history, and the order status SHALL be able to hold exactly these eight values: DRAFT, SENDING, SENT, SEND_ERROR, CREDIT_BLOCKED, AWAITING_FINANCE, APPROVED and REJECTED. Every status change SHALL keep the previous status (empty for the first one), the new status, the user and the date and time. An order SHALL hold one line per product, a quantity from 1 to 9,999, a price and a total never below zero.

#### Scenario: Storage accepts the rules

- **GIVEN** the system with all migrations applied to an empty database
- **WHEN** the order tables and the status values are inspected
- **THEN** the three tables exist and the status has exactly the eight values
- **AND** a second line for the same product in the same order is refused, as are quantity 0, quantity 10,000 and a negative total

### Requirement: Create a draft

A SELLER SHALL be able to create a draft order for a customer of the own portfolio. The answer SHALL be 201 with the order body (the body of reading the order, without `history`): status DRAFT, no items, total 0, the customer code and company name, and the credit position. The draft SHALL record the creating user, the customer's seller at that moment and a first status entry from nothing to DRAFT with that user and time. The customer SHALL be eligible for a new order: a customer that has an overdue receivable, is blocked or is inactive SHALL be refused with 409 and the reasons (OVERDUE_RECEIVABLES, CUSTOMER_BLOCKED, CUSTOMER_INACTIVE), even when credit is left, and nothing SHALL be stored. Two creations for the same customer SHALL create two distinct drafts.

#### Scenario: Seller creates a draft

- **GIVEN** an eligible customer of the seller Patrícia
- **WHEN** Patrícia creates a draft for that customer
- **THEN** the answer is 201 with status DRAFT, empty `items`, `totalCents` 0, the customer's code and name and the credit position
- **AND** the stored draft names Patrícia as creator and has exactly one status entry, from nothing to DRAFT, with her user and a time

#### Scenario: Customer that cannot order is refused with reasons

- **WHEN** Patrícia creates a draft for a customer with an overdue receivable, for a blocked one, for an inactive one, and for one both blocked and overdue
- **THEN** each answer is 409 with the reasons OVERDUE_RECEIVABLES, CUSTOMER_BLOCKED, CUSTOMER_INACTIVE, or both reasons in that order, and no draft exists
- **AND** a customer with credit left but an overdue receivable is still refused

#### Scenario: Customer of another portfolio or a role that cannot create

- **WHEN** Patrícia creates a draft for a customer of Juliana, or a seller without a seller code, a MANAGER, a FINANCE user or an ADMIN creates one
- **THEN** the answer is 403 and nothing is stored
- **AND** a request without a session is answered 401, and an unknown customer code from a seller with a seller code is answered 404

#### Scenario: Invalid body

- **WHEN** the body has no `customerCode`, an extra key, or a code longer than 64 characters
- **THEN** a SELLER gets 400
- **AND** a MANAGER with the same body gets 403, not 400

#### Scenario: Creating twice gives two drafts

- **WHEN** Patrícia creates two drafts for the same customer
- **THEN** two distinct drafts exist

#### Scenario: A failure while saving leaves nothing behind

- **GIVEN** saving the first status entry fails
- **WHEN** Patrícia creates a draft for an eligible customer
- **THEN** the answer is 500 with a generic detail and no draft exists

### Requirement: Replace the items of a draft

The owner of a DRAFT order SHALL be able to replace all its items with a list of `productCode` and `quantity`, and the answer SHALL be 200 with the order body (the body of reading the order, without `history`). The price of each line SHALL be the product's ERP list price at that moment, read by the server; the request SHALL NOT carry a price, a subtotal, a total or a discount, and any such key, at the top level or in an item, SHALL be refused with 400 leaving the draft unchanged. Only active products SHALL be accepted. Lines of the same product SHALL be summed into one line. Quantities SHALL be integers from 1 to 9,999 (also after summing) and the list SHALL have at most 50 items. When the request is refused with 422 because products are inactive or unknown, the answer SHALL be a problem of type `product-not-available` listing every refused product code, sorted, in `productCodes`; when it is refused because a summed quantity is above 9,999, the problem SHALL be of type `quantity-too-large` listing every such product code, sorted, in `productCodes`. Every product SHALL be checked before the total is summed, so a refused product is reported even after a line that alone would overflow the total. A product whose unit is a metre unit (M or MT, ignoring case and spaces) SHALL be marked `needsReview` true with the quantity unchanged and no conversion; every other line SHALL have `needsReview` false. The subtotal of a line SHALL be quantity times unit price, the total the sum of the subtotals, all in integer cents, and a total above 2,147,483,647 cents SHALL be refused. An empty list SHALL empty the draft. Items SHALL be listed ordered by product code. A refused request SHALL leave the previous items and total untouched.

#### Scenario: Prices come from the table and duplicates are summed

- **GIVEN** a draft of Patrícia and active products A priced 1,890 cents and B priced 4,500 cents, neither in metres
- **WHEN** she replaces the items with A 40, A 10 and B 3
- **THEN** the answer is 200 with one line for A of quantity 50, unit price 1,890, subtotal 94,500, one line for B with subtotal 13,500, total 108,000 and `needsReview` false for both
- **AND** a second replacement removes every earlier line

#### Scenario: Metre items are flagged for review

- **GIVEN** products with unit `M`, `MT`, `m ` (lower case with a space) and `UN`
- **WHEN** the draft is replaced with quantity 300 of each
- **THEN** the first three lines have `needsReview` true with quantity 300, the `UN` line has false, and the total includes all of them

#### Scenario: Price or total sent by the client is refused

- **WHEN** the body carries `unitPriceCents`, `priceCents`, `subtotalCents`, `totalCents` or `discount`, at the top level or inside an item
- **THEN** the answer is 400 and the draft's items and total are unchanged

#### Scenario: Quantity and size limits

- **WHEN** a quantity is 0, -1, 1.5, "3" or 10,000, or `items` is missing, or the list has 51 items
- **THEN** the answer is 400 and nothing is saved
- **AND** quantities 1 and 9,999, 50 distinct lines and an empty list are answered 200, the empty list giving no items and total 0
- **AND** the same product twice with 6,000 and 6,000 is answered 422 of type `quantity-too-large` with that product code in `productCodes`, because the sum is above 9,999

#### Scenario: Inactive or unknown products are refused

- **WHEN** an inactive product or a code that does not exist is sent, alone or with valid lines
- **THEN** the answer is 422 of type `product-not-available` and the draft keeps its previous items and total
- **AND** `productCodes` lists exactly the inactive or unknown codes, sorted, and not the valid ones

#### Scenario: Every refused product is named, also after a line that overflows the total

- **GIVEN** a valid line whose total alone is above 2,147,483,647 cents, followed by two inactive products and a code that does not exist
- **WHEN** the replacement is sent
- **THEN** the answer is 422 of type `product-not-available` and `productCodes` lists the three codes sorted, not the overflow

#### Scenario: A total that does not fit is refused

- **WHEN** the replacement would give a total above 2,147,483,647 cents
- **THEN** the answer is 422 and nothing is saved

#### Scenario: Sending the same replacement twice

- **WHEN** the same replacement is sent twice
- **THEN** both answers are equal and the draft has no duplicated lines

#### Scenario: A failure while replacing keeps the previous items

- **GIVEN** a draft with items and a replacement that fails while being saved
- **WHEN** the replacement runs
- **THEN** the answer is 500 with a generic detail and the previous items and total remain exactly as before

#### Scenario: Concurrent replacements never mix

- **WHEN** two replacements with different bodies run at the same time, repeatedly
- **THEN** the final draft is exactly one of the two bodies and its total equals the sum of its lines
- **AND** a replacement racing a change of the order status to SENDING either applies before that change or is answered 409 with the items untouched

### Requirement: Drafts change only while in DRAFT and while the customer is eligible

A replacement SHALL be answered 409 (a problem of type order-not-draft) when the order status is not DRAFT, leaving items, total, update time and status history unchanged. A replacement SHALL also check the customer again as at creation, answering 409 (a problem of type customer-not-eligible) with the reasons when the customer now has an overdue receivable, is blocked or is inactive, leaving the items unchanged. Reading a draft SHALL never be refused for these reasons.

#### Scenario: Orders outside DRAFT do not change

- **GIVEN** orders whose status is each of SENDING, SENT, SEND_ERROR, CREDIT_BLOCKED, AWAITING_FINANCE, APPROVED and REJECTED
- **WHEN** their owner replaces the items
- **THEN** each answer is 409, items, total and update time are unchanged, no status entry is added, and reading the order still works

#### Scenario: Customer became ineligible after the draft was created

- **GIVEN** a draft whose customer later got an overdue receivable or was blocked
- **WHEN** the owner replaces the items
- **THEN** the answer is 409 with the reasons and the items are unchanged
- **AND** reading the draft is answered 200

### Requirement: Read a draft with total and credit position

A user allowed to see an order (capability `order-tracking`) SHALL be able to read it: id, status, customer code and company name, items with `productCode`, `description`, `unit`, `quantity`, `unitPriceCents`, `subtotalCents` and `needsReview`, `totalCents` and `credit` with `availableCents` and `exceedsCents`. `unitPriceCents` SHALL be the price stored when the items were replaced, while `description` and `unit` SHALL be the current ones of the product. `availableCents` SHALL be the customer's available credit today in Recife (RN-01), possibly negative, and `exceedsCents` SHALL be the larger of 0 and the total minus the available credit. Reading SHALL never block an order because of credit. The one exception to showing `credit`: it SHALL be null when the reader is a SELLER and the customer is outside the seller's current portfolio.

#### Scenario: Credit position of a draft

- **GIVEN** a customer with limit 2,000,000, open receivables 500,000 and none overdue
- **WHEN** the owner reads a draft with total 1,500,000, and then one with total 1,500,001
- **THEN** `availableCents` is 1,500,000 and `exceedsCents` is 0, then 1
- **AND** for a customer whose available credit is negative, `exceedsCents` is the total minus that negative number

#### Scenario: Stored price survives a table change

- **GIVEN** a draft priced at 1,890 cents
- **WHEN** the product's list price becomes 2,000 and the product is deactivated, and the owner reads the draft
- **THEN** `unitPriceCents` is still 1,890, the total is the original, and description and unit are the product's current ones
- **AND** replacing the items with that product is then answered 422, and with another product stores that product's current table price

### Requirement: Ownership and portfolio of drafts

Only the SELLER who created an order SHALL be able to change it, and only while the customer belongs to that seller's current portfolio (the seller code of the user equals the customer's seller code, read on every request). Any other SELLER SHALL receive 403, a MANAGER, FINANCE or ADMIN user 403, a SELLER without a seller code 403, an unknown order id 404, an `id` that is not a UUID 400 and a request without a session 401. Nothing SHALL change when access is refused. Who may read an order is defined by the capability `order-tracking`.

#### Scenario: Another seller or another role

- **GIVEN** a draft of Patrícia
- **WHEN** Juliana, a MANAGER, a FINANCE user or an ADMIN replaces its items
- **THEN** each answer is 403 and nothing changes
- **AND** an unknown order id is 404, an `id` that is not a UUID is 400 and no session is 401

#### Scenario: Customer left the seller's portfolio

- **GIVEN** a draft of Patrícia whose customer was moved to Juliana by a synchronization
- **WHEN** Patrícia replaces its items, and then reads it
- **THEN** the replacement is 403 and the reading is 200 with `credit` null

#### Scenario: Seller without a seller code

- **WHEN** a seller without a seller code reads or replaces an order
- **THEN** the answer is 403

### Requirement: Safe errors and contract

Every answer of these routes SHALL be validated before being sent; an answer that breaks its own contract SHALL be 500 with a generic detail, never 400. A failure of the database SHALL be answered 500 with a generic detail, and the log SHALL carry no company name, code, CNPJ or text from the customer. The published contract SHALL document the products and orders routes, their statuses, the 409 body with the reasons, the eight order statuses and request schemas without any price field.

#### Scenario: Database failure

- **GIVEN** the database fails while reading customers, products or orders, or while saving a draft
- **WHEN** the request runs
- **THEN** the answer is 500 with a generic detail and the logged error carries no company name, code, CNPJ or customer text

#### Scenario: Contract documents the routes

- **WHEN** the contract is generated
- **THEN** it lists the products and orders routes with the statuses above, the reasons body of 409 and no price field in any request
