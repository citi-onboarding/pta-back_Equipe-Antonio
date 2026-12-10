## MODIFIED Requirements

### Requirement: Read a draft with total and credit position

A user allowed to see an order (capability `order-tracking`) SHALL be able to read it: id, status, customer code and company name, items with `productCode`, `description`, `unit`, `quantity`, `unitPriceCents`, `subtotalCents` and `needsReview`, `totalCents` and `credit` with `availableCents`, `exceedsCents` and `source`. `unitPriceCents` SHALL be the price stored when the items were replaced, while `description` and `unit` SHALL be the current ones of the product. `availableCents` SHALL be the order-tracking credit position (RN-01), using current ERP figures or synchronized fallback and deducting other orders in transit, and MAY be negative, and `exceedsCents` SHALL be the larger of 0 and the total minus the available credit. Reading SHALL never block an order because of credit. The one exception to showing `credit`: it SHALL be null when the reader is a SELLER and the customer is outside the seller's current portfolio.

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

## ADDED Requirements

### Requirement: Return an order to draft

`POST /api/v1/orders/{id}/back-to-draft` SHALL validate the session and SELLER role before validating the UUID and optional empty JSON body. It SHALL enforce the shared submission rate limit. A SELLER without a seller code SHALL receive 403. An unknown order or one the seller cannot read SHALL answer the same 404, with the same body. An order the seller reads but may not return, because the seller did not create it or created it and lost the customer, SHALL answer 403 (ADR-0036). Only the creator with the customer in the current portfolio SHALL return a CREDIT_BLOCKED or REJECTED order. SEND_ERROR and SENDING SHALL instead follow the seller and ERP checks in order-delivery. An authorized request for another status SHALL return 409 `order-not-returnable`. The API SHALL validate all responses and document the request, successful response, conflicts and other error statuses.

A successful return SHALL answer 200 `{"status":"DRAFT"}` and atomically record the transition, requesting user and server time. A return from CREDIT_BLOCKED or REJECTED SHALL have a null note and work with delivery disabled without calling the ERP. The API SHALL update only the order version checked by the request and only while the seller retains the required ownership or portfolio access. If the order changed before the transition, the API SHALL write nothing and return 409 `order-being-sent` when the order is now SENDING, or 409 `order-not-returnable` otherwise.

#### Scenario: Edit and resubmit after a credit block

- **WHEN** the owner returns a CREDIT_BLOCKED order and reduces its total from 5,200,000 to 3,850,000 cents against 4,000,000 cents available
- **THEN** the return is 200 with one audited CREDIT_BLOCKED to DRAFT entry and no ERP request, and the edited draft can be submitted

#### Scenario: Return a rejected order with ERP delivery disabled

- **WHEN** the seller who created a REJECTED order returns it while the customer is still in their portfolio and delivery is off
- **THEN** the API returns 200 and records one REJECTED to DRAFT transition with a null note

#### Scenario: Return authorization and conflicts

- **WHEN** a different seller who does not hold the customer requests a CREDIT_BLOCKED order, a seller requests a missing order, a seller who holds the customer but did not create the order requests it, or a MANAGER or FINANCE user requests a return
- **THEN** the API returns 404, 404, 403, 403 or 403 respectively with no change
- **AND** a seller otherwise authorized to return an order in an unsupported state gets 409 `order-not-returnable`

#### Scenario: Concurrent order transitions

- **WHEN** two returns race or a return races against a retry claim on the same version
- **THEN** exactly one request wins the transition and the other receives 409 without recording a second transition for that version

#### Scenario: Published return contract

- **WHEN** the OpenAPI contract is generated
- **THEN** it documents the route with 200, 400, 401, 403, 404, 409, 415, 429 and 503, including all return conflict types
