## MODIFIED Requirements

### Requirement: Create a draft

A SELLER SHALL be able to create a draft order for a customer of the own portfolio. The answer SHALL be 201 with the order body (the body of reading the order, without `history`): status DRAFT, no items, total 0, the customer code and company name, and the credit position. The draft SHALL record the creating user, the customer's seller at that moment and a first status entry from nothing to DRAFT with that user and time. The customer SHALL be eligible for a new order: a customer that has an overdue receivable, is blocked or is inactive SHALL be refused with 409 and the reasons (OVERDUE_RECEIVABLES, CUSTOMER_BLOCKED, CUSTOMER_INACTIVE), even when credit is left, and nothing SHALL be stored. Two creations for the same customer SHALL create two distinct drafts. A customer outside the seller's current portfolio, including one the seller served before, SHALL be answered exactly like a code that does not exist: 404 with the same `type`, `title` and `detail`, and nothing SHALL be stored (RN-08, ADR-0036).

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
- **THEN** Patrícia's answer is 404 with the same `type`, `title` and `detail` as for an unknown customer code, every other answer is 403, and nothing is stored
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

### Requirement: Ownership and portfolio of drafts

Only the SELLER who created an order SHALL be able to change it, and only while the customer belongs to that seller's current portfolio (the seller code of the user equals the customer's seller code, read on every request). A SELLER who cannot read the order (capability `order-tracking`) SHALL receive the same 404, with the same body, as for an unknown order id, so the order's existence does not leak (RN-08, ADR-0036). A SELLER who reads the order but may not change it, because the seller holds the customer but did not create the order or created it and lost the customer, SHALL receive 403. A MANAGER, FINANCE or ADMIN user SHALL receive 403, a SELLER without a seller code 403, an unknown order id 404, an `id` that is not a UUID 400 and a request without a session 401. Nothing SHALL change when access is refused. Who may read an order is defined by the capability `order-tracking`.

#### Scenario: Another seller or another role

- **GIVEN** a draft of Patrícia
- **WHEN** Juliana, who does not hold the customer, replaces its items
- **THEN** the answer is 404 with the same body as for an unknown order id, and nothing changes
- **AND** a MANAGER, a FINANCE user or an ADMIN gets 403, an unknown order id is 404, an `id` that is not a UUID is 400 and no session is 401

#### Scenario: Seller who reads the order but did not create it

- **GIVEN** a draft of Juliana whose customer was moved to Patrícia by a synchronization
- **WHEN** Patrícia replaces its items, submits, retries, forwards or returns it to draft
- **THEN** each answer is 403, nothing changes and reading the order is 200

#### Scenario: Customer left the seller's portfolio

- **GIVEN** a draft of Patrícia whose customer was moved to Juliana by a synchronization
- **WHEN** Patrícia replaces its items, and then reads it
- **THEN** the replacement is 403 and the reading is 200 with `credit` null

#### Scenario: Seller without a seller code

- **WHEN** a seller without a seller code reads or replaces an order
- **THEN** the answer is 403
