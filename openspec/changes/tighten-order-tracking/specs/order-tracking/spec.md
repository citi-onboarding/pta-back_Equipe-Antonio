## MODIFIED Requirements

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
