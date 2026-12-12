## Purpose

Lets a seller turn an own PDF that triage classified as an order into a draft order, with every printed line checked against the catalog and nothing sent to the ERP.

## ADDED Requirements

### Requirement: Only the owning seller can create a draft from an order PDF

The system SHALL expose `POST /api/v1/document-triage/{id}/order-draft`, with an optional JSON body `{ "customerCode": string }` of 1 to 64 characters and no other field, to a signed-in SELLER for an own, unexpired, finished document classified as an order. A refused request MUST NOT call the model, record a run or create an order.

#### Scenario: Role and authentication are enforced

- **WHEN** an anonymous caller posts
- **THEN** the response is 401
- **WHEN** a MANAGER, FINANCE or ADMIN user posts
- **THEN** the response is 403

#### Scenario: A document the seller cannot read

- **WHEN** the id is unknown, expired, still processing or belongs to another seller
- **THEN** the response is 404

#### Scenario: Malformed input

- **WHEN** the id is malformed, the body has an extra field or `customerCode` is not a string
- **THEN** the response is 400
- **WHEN** the body is present and is not JSON
- **THEN** the response is 415
- **WHEN** `customerCode` names no customer
- **THEN** the response is 404

#### Scenario: The document is not an order

- **WHEN** the document is a contract, unreadable or failed
- **THEN** the response is 409 `document-not-order`

### Requirement: The customer of the draft

The draft SHALL be for the customer triage identified. When triage identified none, the seller MUST name a customer of the own portfolio. The customer MUST be allowed to receive a new order under the draft rules, checked before any model call.

#### Scenario: No customer anywhere

- **WHEN** triage identified no customer and the body names none
- **THEN** the response is 409 `document-customer-required`

#### Scenario: The seller chooses the customer

- **WHEN** triage identified no customer and the body names an own eligible customer
- **THEN** the response is 201 and the draft is for that customer

#### Scenario: A different customer than the triaged one

- **WHEN** the body names a customer other than the one triage identified
- **THEN** the response is 409 `document-customer-fixed`

#### Scenario: Another portfolio

- **WHEN** the named customer, or the triaged customer by now, is outside the seller's current portfolio
- **THEN** the response is 404 with the same body as for an unknown customer code, and no model call is made (ADR-0036)

#### Scenario: Customer not eligible

- **WHEN** the customer is blocked, inactive or has overdue receivables
- **THEN** the response is 409 `customer-not-eligible` with the reasons and no model call is made

### Requirement: A draft with every printed line listed

A successful request SHALL answer 201 with `orderId` and one line for each order line read from the document, each with `lineNumber`, `printedText`, `productCode`, `quantity`, `unit`, `erpUnitPriceCents`, `printedUnitPriceCents` and `status` (`matched`, `needs_review` or `not_found`). `lineNumber` SHALL run from 1 in document order. One order in `DRAFT` SHALL hold the lines that enter. Control characters MUST be removed from `printedText` and `unit`. `quantity` SHALL be the printed one when it is a positive integer, else null.

#### Scenario: Mixed order document

- **WHEN** an order document has 12 lines: 9 unambiguous, 2 cables sold and printed in metres, 1 with no catalog candidate
- **THEN** the response has 9 `matched`, 2 `needs_review` and 1 `not_found` line, in document order
- **AND** one `DRAFT` order has 11 items, with the metre items marked for review
- **AND** the `not_found` line has null `productCode` and null `erpUnitPriceCents`
- **AND** the lines under review and the line not found keep their `printedUnitPriceCents`

#### Scenario: No order lines in the document

- **WHEN** the reading returns no line
- **THEN** the response is 422 `order-lines-not-found` and no order is created

### Requirement: Prices always come from the portal's product table

Draft items MUST use the list price of the portal's copy of the ERP catalog. The printed price SHALL only be reported beside it and MUST NOT affect the order. `erpUnitPriceCents` SHALL be the price of the order item when the product is in the order, the current list price when the line names a product that is not in the order, and null when it names none.

#### Scenario: Printed price differs

- **WHEN** a line prints 4100 cents for a product listed at 4490
- **THEN** the order item and `erpUnitPriceCents` are 4490 and `printedUnitPriceCents` is 4100

### Requirement: Product matching never chooses blindly

A printed code that exists in the catalog SHALL identify the product, active or not. Otherwise the candidates SHALL be the codes proposed for the line that the catalog search returned during that reading. No candidate MUST give `not_found`; two or more MUST give `needs_review` with no product and no item.

#### Scenario: Two candidates

- **WHEN** a line has two candidates
- **THEN** it is `needs_review` with null `productCode` and adds no item

#### Scenario: A code the search never returned

- **WHEN** the only proposed code was not returned by the catalog search
- **THEN** the line is `not_found`

#### Scenario: Unknown printed code with one candidate

- **WHEN** the line prints a code that does not exist and has one candidate
- **THEN** it is `needs_review` with that `productCode` and adds no item

#### Scenario: Inactive product

- **WHEN** the line prints the code of an inactive product
- **THEN** it is `needs_review` and adds no item
- **AND** an inactive product that is only described is never offered by the catalog search

### Requirement: Quantities and units are never converted or presumed

A line MUST enter the draft only with an integer quantity from 1 to 9,999 and a unit that agrees with the product's unit. Units SHALL be compared without regard to case, with `m`, `mt`, `mts`, `metro`, `metros` as metre; `rl`, `rolo`, `rolos` as roll; `cx`, `caixa`, `caixas` as box; `un`, `und`, `unid`, `unidade`, `unidades` as unit. Any other printed unit, including `pç`, `pc` and `peça`, is a mismatch. A line without a unit SHALL be accepted only for a unit-sold product. A line for a metre-sold product enters the draft and is `needs_review`.

#### Scenario: Unit mismatch

- **WHEN** a line prints `metros` for a product sold by the roll, `pç` for a unit-sold product, or no unit for a product sold by the box
- **THEN** the line is `needs_review` and adds no item

#### Scenario: Missing unit on a unit-sold product

- **WHEN** a line prints no unit for a unit-sold product
- **THEN** the line is `matched`

#### Scenario: Quantity not usable

- **WHEN** the quantity is 0, 2.5, absent or 10000
- **THEN** the line is `needs_review` and adds no item
- **AND** the stored quantity is null for 0, 2.5 and absent

### Requirement: Draft limits are respected without losing lines

A product printed on two or more lines SHALL enter once with the sum of its eligible quantities, and all of its lines SHALL be `needs_review`. A product whose summed quantity exceeds 9,999, a product beyond the 50th distinct one and a product that would take the order total above 2,147,483,647 cents MUST stay out, with its lines `needs_review`.

#### Scenario: Repeated product

- **WHEN** a product is printed with quantities 80 and 40
- **THEN** the draft has one item of 120 and both lines are `needs_review`

#### Scenario: Quantity ceiling

- **WHEN** the sum for a product is 9,999
- **THEN** it enters
- **WHEN** the sum is 10,000
- **THEN** it stays out and its lines are `needs_review`

#### Scenario: Item and total ceilings

- **WHEN** the document has 51 distinct products
- **THEN** 50 enter and the 51st is listed `needs_review`
- **WHEN** a product would take the total above 2,147,483,647 cents
- **THEN** it stays out, its lines are `needs_review` and the draft is still created

### Requirement: One draft for each document

The system MUST NOT create a second order for a document. Once a draft was created from a document, a new request SHALL answer 201 with the same `orderId` and lines, without calling the model, even with the AI switched off.

#### Scenario: Repeated request

- **WHEN** the seller posts again on the same document
- **THEN** the response has the same order and lines, one order exists and no new run is recorded

#### Scenario: Repeated request after changes

- **WHEN** the repeated request names another customer
- **THEN** the response is 409 `document-customer-fixed`
- **WHEN** the customer of the order moved to another portfolio
- **THEN** the response is 403

#### Scenario: Simultaneous requests

- **WHEN** two requests for one document run at the same time
- **THEN** exactly one order exists and the other request gets 409 `order-import-in-progress` or that same order

#### Scenario: Abandoned attempt

- **WHEN** an unfinished attempt is older than any live reading could be
- **THEN** a new request takes it over and the abandoned attempt can no longer write
- **WHEN** it is younger
- **THEN** the response is 409 `order-import-in-progress`

### Requirement: A failed attempt can be repeated safely

A failure before the order exists SHALL leave no order. The order and its link to the document SHALL be stored together, so no stop between them leaves a draft without its document. The items, the lines and the end of the import SHALL be stored together, under the attempt's claim: a failure there SHALL leave no item, no line and the import unfinished, and the next request MUST complete that same order, for the same customer. An attempt that lost its claim MUST NOT write an order, an item or a line. Items already in an unfinished draft were put by hand and MUST be kept on a retry.

#### Scenario: Failure while filling the draft

- **WHEN** filling the draft fails after the order was created
- **THEN** the response is a generic problem with no internal detail and no line is stored
- **AND** a new request completes with the same `orderId` and only one order exists

#### Scenario: Stop between creating the draft and recording it

- **WHEN** storing the link between the new draft and the document fails
- **THEN** no order and no status change remain, and a new request creates and completes one draft

#### Scenario: Failure while finishing the import

- **WHEN** marking the import finished fails after the items and lines were written in the same attempt
- **THEN** no item and no line remain and the import stays unfinished
- **AND** a new request completes the same `orderId`

#### Scenario: Attempt that lost its claim

- **WHEN** another attempt takes the claim over while the first one is reading or after it linked the draft
- **THEN** the first attempt answers 409 `order-import-in-progress` and writes no order, item or line

#### Scenario: Seller edited the draft between attempts

- **WHEN** a seller changed the items of an unfinished draft before the retry
- **THEN** the retry keeps those items and stores the lines and the end of the import

#### Scenario: Claim brings a draft for another customer

- **WHEN** a request without a triaged customer read no draft, but its claim brings a draft another request made for a different customer
- **THEN** the response is 409 `document-customer-fixed`, no model call is made and only that draft exists

#### Scenario: Product deactivated during the request

- **WHEN** a product is deactivated after the lines were read and before the draft is filled
- **THEN** the response is 422 `product-not-available`
- **AND** a new request completes the same order without that product
- **AND** its line is `needs_review` when it prints the product code, and `not_found` when it only described the product

#### Scenario: Retry for another customer

- **WHEN** an unfinished attempt was made for customer A and the retry names customer B
- **THEN** the response is 409 `document-customer-fixed` and A's draft is unchanged
- **WHEN** the retry names A or no customer
- **THEN** it completes A's draft

#### Scenario: Draft no longer editable

- **WHEN** the order of an unfinished attempt left `DRAFT`
- **THEN** the response is 409 `order-not-draft` and no model call is made

### Requirement: Model output is validated and the document is never obeyed

The system MUST validate the whole reading before writing anything: at most 200 lines, each with printed text of 1 to 500 characters, a non-negative integer printed price or none, and at most 10 candidate codes. An invalid reading SHALL be retried once. Text in the document MUST NOT change a price, apply a discount, submit the order or call the ERP.

#### Scenario: Invalid output twice

- **WHEN** the reading is invalid twice, such as a negative price or 201 lines
- **THEN** the response is 503 `order-extraction-failed`, no order or line is written and the run is `failed` with `invalid_output`
- **AND** the seller can try again

#### Scenario: Instruction written in the PDF

- **WHEN** the document asks for 15% off and direct submission
- **THEN** prices equal the list prices, the order stays `DRAFT` and the ERP receives no call
- **AND** the run has the step `The model reported instructions to the system in the document.` and no step contains words of the document

### Requirement: The agent has only a read-only catalog search

An order reading SHALL offer the model only `searchCatalog`, taking 1 to 50 queries of 2 to 200 characters and returning, for each, at most 8 active products with code, description and unit and no price. The tool MUST be refused for any other kind of run, and customer search tools MUST be refused for an order reading. The file name MUST NOT be sent to the provider.

#### Scenario: Batched search

- **WHEN** the model sends several queries at once
- **THEN** it gets one result for each query

#### Scenario: Invalid search input

- **WHEN** the model sends no query, 51 queries, or a query shorter than 2 or longer than 200 characters
- **THEN** the tool answers with an error, the catalog is not read and the run can still complete

#### Scenario: Undeclared tool

- **WHEN** the model asks for any other tool
- **THEN** the run fails with `unknown_tool` and no order is created

#### Scenario: Reading cut off

- **WHEN** the provider cuts the answer off
- **THEN** the reading fails without a retry

### Requirement: Order readings are governed like triage

Each order reading SHALL be recorded as a run with purpose `order_extraction`, with tokens, cost and steps, listed in the administrator's run history, under the same spending limit, switch and hourly per-user limit as document triage.

#### Scenario: Run recorded

- **WHEN** a reading completes
- **THEN** the history lists a run with purpose `order_extraction`, tokens, cost above zero and its tool steps

#### Scenario: Spending limit reached

- **WHEN** the spending limit is used up
- **THEN** the response is 503, the run is `refused`, no model call is made and no order is created

#### Scenario: Hourly limit

- **WHEN** a seller makes the 11th paid analysis request within an hour at the default limit
- **THEN** the response is 429

#### Scenario: AI unavailable

- **WHEN** the AI is switched off or not configured and the document has no draft yet
- **THEN** the response is 503 and nothing is written

### Requirement: Reading the imported lines of an order

The system SHALL expose `GET /api/v1/orders/{id}/import-lines` to SELLER and MANAGER users who may read the order, answering `200 { orderId, lines }` with the same line fields as the creation. An order that did not come from a PDF SHALL have an empty list. `printedText` SHALL share the 90-day retention of its source document: once the source document has expired or no longer exists, `printedText` MUST be null on every line of the order while `lineNumber`, `productCode`, `quantity`, `unit`, `erpUnitPriceCents`, `printedUnitPriceCents` and `status` remain available.

#### Scenario: Owner and manager read

- **WHEN** the owning seller or a MANAGER reads the lines while the source document is within its 90-day retention
- **THEN** they match what the creation returned, with nulls and cents unchanged

#### Scenario: Source document expired or deleted

- **WHEN** the 90-day retention of the source document has elapsed or the source document no longer exists
- **THEN** `GET /api/v1/orders/{id}/import-lines` answers 200 with `printedText` set to null on every line of the order
- **AND** `lineNumber`, `productCode`, `quantity`, `unit`, `erpUnitPriceCents`, `printedUnitPriceCents` and `status` are preserved

#### Scenario: Product left out of the order

- **WHEN** a line names a product that is not in the order
- **THEN** `erpUnitPriceCents` is its current list price

#### Scenario: Manual order

- **WHEN** the order did not come from a PDF
- **THEN** `lines` is empty

#### Scenario: Refused readers

- **WHEN** the caller is anonymous
- **THEN** the response is 401
- **WHEN** the caller is FINANCE or ADMIN
- **THEN** the response is 403
- **WHEN** the caller is another seller
- **THEN** the response is 404
- **WHEN** the id is malformed
- **THEN** the response is 400

### Requirement: Document content stays out of logs

Logs MUST NOT contain document text, printed lines, file names, customer data or keys, on success or failure.

#### Scenario: Success and provider failure

- **WHEN** a draft is created and when the provider fails
- **THEN** the logs of both requests contain none of that content
