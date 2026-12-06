# order-delivery Specification

## Purpose

Deliver a portal order to the ERP at most once, record how the delivery ended, and let it be retried safely after a failure or an uncertain outcome.

## Requirements

### Requirement: ERP order writes are off unless switched on

The order delivery SHALL be composed only when `ERP_ORDER_WRITES` is `on`. The variable SHALL accept only `off` and `on`, SHALL default to `off`, and the server SHALL refuse to start with any other value or with `on` and any of `ERP_API_URL`, `ERP_API_KEY` or `ORDER_PRICE_QUOTE_SECRET` missing, naming only the missing variables. At startup the server SHALL write one `info` log with code `ERP_ORDER_WRITES` and `erpOrderWrites` saying whether the writes are on. With `off`, submissions and retries SHALL answer 503 without a type and without any ERP call, whatever else is configured.

#### Scenario: The three variables alone do not write

- **WHEN** the ERP address, key and quote secret are set and `ERP_ORDER_WRITES` is unset or `off`
- **THEN** a submission returns 503 and keeps DRAFT, a retry returns 503 and keeps SEND_ERROR, and the ERP is never called

#### Scenario: Writes on without their variables

- **WHEN** `ERP_ORDER_WRITES` is `on` and one of the three variables is missing, or the switch has another value
- **THEN** the server does not start and the message names the variable without any value

#### Scenario: Startup says whether the writes are on

- **WHEN** the application starts
- **THEN** one `info` log with code `ERP_ORDER_WRITES` says `on` or `off`, with neither the key nor the ERP address

### Requirement: One stable ERP order request per portal order

Every delivery attempt of an order SHALL send `POST /v1/pedidos` with `Idempotency-Key` equal to the order id and a body with only `cliente`, `itens` (each with only `produto` and `quantidade`, sorted by product code) and `referenciaPortal` equal to the order id. The content SHALL come only from the items stored when the order entered SENDING, so every attempt of that content is identical. The portal SHALL never send a price. Each attempt SHALL make at most one such request, with a 20-second deadline and no automatic repetition, even when the ERP advertises `Retry-After`.

#### Scenario: Deliver an accepted order

- **WHEN** the owner submits an eligible draft and the ERP accepts it with number 70001
- **THEN** the API returns 200 `{"status":"SENT","erpOrderNumber":70001}` after exactly one ERP order request with the order id as key and reference and no price
- **AND** the order is SENT with number 70001 and its history records DRAFT to SENDING to SENT with the user and time

#### Scenario: Deliver the largest order

- **WHEN** an order has 50 lines, one of them with quantity 9999
- **THEN** the ERP order request carries exactly those 50 lines

#### Scenario: Return the stored result of a delivered order

- **WHEN** a delivery is asked for an order that is already SENT
- **THEN** its stored ERP number is the result and the ERP is not called

### Requirement: One delivery at a time

An order SHALL enter SENDING only from DRAFT, SEND_ERROR, AWAITING_FINANCE (through APPROVED, by a financial approval) or a stale SENDING, through a conditional transition recorded atomically with its history. A request that loses this transition SHALL change nothing and SHALL not call the ERP; a submission or retry that loses it SHALL receive 409 of type `order-being-sent` with the detail `Este pedido já está sendo enviado.`.

#### Scenario: Two submissions at the same time

- **WHEN** two submissions of the same draft arrive at the same time
- **THEN** exactly one ERP order request is made, one response is 200 and the other is 409 `order-being-sent`
- **AND** history holds one DRAFT to SENDING transition

#### Scenario: Two retries at the same time

- **WHEN** two retries of the same SEND_ERROR order arrive at the same time
- **THEN** at most one ERP order request is made, one response is 200 and the other is 409 `order-being-sent`

### Requirement: Classified delivery outcome

A success answer SHALL be accepted only when it is valid and names the same customer, the same reference and the same product and quantity pairs; the order SHALL then be SENT with the ERP number and the API SHALL return 200 with `status` `SENT`, `erpOrderNumber` and `valuesChanged`. A 429, 401, 400 or 409 answer SHALL leave the order in SEND_ERROR and return 503 `order-send-failed`. A 409 answer SHALL also write an error log with only a fixed code, the order id and the status. A 422 answer SHALL return the order to DRAFT, with editable items, and return 422 of type `order-refused-by-erp` whose `detail` is a Portuguese reason built by the portal and whose `productCodes` lists the refused products sent by the portal, possibly empty. The reason SHALL be recorded as the history note and SHALL not contain ERP text.

#### Scenario: ERP rejects the attempt without creating the order

- **WHEN** the ERP answers 429, 401 or 400 to the order request, even with `Retry-After`
- **THEN** exactly one request is made and no search, the API returns 503 `order-send-failed`, the order is SEND_ERROR and history records SENDING to SEND_ERROR with a null note

#### Scenario: ERP unavailable after creating the order

- **WHEN** the ERP answers 503, even with `Retry-After`, and lists one order with the reference and the same content
- **THEN** the order is SENT with that number after exactly one order request

#### Scenario: ERP unavailable and the order not found

- **WHEN** the ERP answers 503 and the search does not find the order or cannot complete
- **THEN** exactly one order request is made, the API returns 503 `order-send-failed` and the order is SEND_ERROR

#### Scenario: ERP key conflict

- **WHEN** the ERP answers 409 to the order request
- **THEN** the order is SEND_ERROR, the API returns 503 and one error log with code `ORDER_ERP_KEY_CONFLICT` carries only the code, the order id and the status

#### Scenario: ERP refuses a product

- **WHEN** the ERP answers 422 naming the sent product P00099
- **THEN** the API returns 422 `order-refused-by-erp` with detail `O ERP recusou o produto P00099.` and `productCodes` `["P00099"]`
- **AND** the order is DRAFT with that history note and its items can be replaced again

#### Scenario: ERP refuses several products, the customer or something unrecognized

- **WHEN** the 422 names several sent products, or the customer, or nothing the portal recognizes
- **THEN** the detail is respectively `O ERP recusou os produtos P00012, P00099.`, `O ERP recusou o cliente do pedido.` or `O ERP recusou o pedido. Revise os itens e envie de novo.`
- **AND** no text sent by the ERP is echoed

### Requirement: Uncertain outcomes are checked in the ERP

A delivery SHALL be uncertain after a 503, 502, 504, 500, any other unexpected status, a deadline, a transport failure or abort, or a success answer that is invalid or does not match the request. The portal SHALL then search the ERP orders by the reference once and SHALL not post again in that request. Exactly one order with the reference and the same content SHALL make the order SENT with its number; anything else SHALL leave it in SEND_ERROR. When the history of an order has any entry into SEND_ERROR, including the synthetic one of a take-over, the search SHALL run before the order request, whatever refusals came after it: one matching order SHALL be adopted without posting; a conclusive absence SHALL allow the post; a failed or inconclusive search, a different content or more than one match SHALL leave SEND_ERROR without posting, and the last two SHALL write an error log. An order whose earlier attempts were only refused SHALL be posted without a search. Every search SHALL pass as its anchor the first entry of the order into SENDING less 10 minutes, and SHALL read pages of 50 within a 15-second deadline: with the anchor, the first page and then from the last page back until a page whose rows were all created before the anchor, falling back to every page on any doubt; without an entry into SENDING, every page. Absence is conclusive only when the pages read had consistent page data and an unchanged total. A 201 whose creation time is before the anchor SHALL still make the order SENT and SHALL write one error log with code `ORDER_ERP_SEARCH_MISSED`, the order id and the ERP number only. A search that ends SHALL log `ORDER_ERP_SEARCH_PAGES` at info with the number of pages read and its duration, and neither the reference nor any body. A listed order of others SHALL be read only for its number and reference, so one without the reference, the items or the totals SHALL not fail the search; an order with the searched reference SHALL be complete, or the search fails.

#### Scenario: Timed-out order found in the ERP

- **WHEN** the order request is uncertain and the ERP lists one order 70002 with the reference and the same content
- **THEN** the order is SENT with 70002 after exactly one order request

#### Scenario: Timed-out order that cannot be confirmed

- **WHEN** the order request is uncertain and the search finds nothing, is unavailable, exceeds its deadline or returns inconsistent pages
- **THEN** the order is SEND_ERROR, the API returns 503 and no second order request is made

#### Scenario: Order listed only after the first failure

- **WHEN** a submission timed out and left SEND_ERROR, and the ERP lists the order before the retry
- **THEN** the retry marks it SENT with that number, and only one order request was made across both calls

#### Scenario: Corrected draft after a refusal

- **WHEN** a submission was refused with 422, the seller edits the draft and submits it again
- **THEN** one order request is made without listing the ERP orders

#### Scenario: Corrected draft after a failure and a refusal

- **WHEN** a submission left SEND_ERROR, its retry was refused with 422, and the seller edits the draft and submits it again an hour later
- **THEN** the ERP orders are searched before the order request, from 10 minutes before the first entry into SENDING

#### Scenario: Approval after a failure and a refusal

- **WHEN** an approved order left SEND_ERROR, its retry was refused with 422, and finance approves it again after a new forward
- **THEN** the ERP orders are searched before the order request, from 10 minutes before the first entry into SENDING; without the failure, the approval only posts

#### Scenario: ERP answers an order created before the anchor

- **WHEN** the ERP answers 201 with a creation time before the first entry into SENDING less 10 minutes
- **THEN** the order is SENT with that number and one error log `ORDER_ERP_SEARCH_MISSED` carries only the order id and the ERP number

#### Scenario: Ambiguous search before a new attempt

- **WHEN** a retry cannot complete the search, or finds two orders with the reference, or one with different content
- **THEN** no order request is made and the order stays SEND_ERROR, with an error log for the last two

#### Scenario: Result cannot be stored

- **WHEN** the ERP accepted the order but SENT cannot be stored
- **THEN** the API returns 503 and the order is SEND_ERROR, or stays SENDING if that cannot be stored either
- **AND** a later retry finds the order by its reference and marks it SENT without a new order request

### Requirement: Retry of a failed or stuck delivery

`POST /api/v1/orders/{id}/retry` SHALL accept a UUID and no body field. Only the authenticated SELLER who owns the order, with the customer still in the seller's portfolio, SHALL use it. It SHALL accept an order in SEND_ERROR for at least 30 seconds since the failure, or in SENDING for more than 2 minutes, recording a take-over as SENDING to SEND_ERROR to SENDING, the first entry with the note `Registrado pelo sistema: o envio anterior ficou sem resposta e foi retomado.` and the second with a null note. A SEND_ERROR of less than 30 seconds SHALL answer 409 `order-being-sent` with the detail `Aguarde alguns segundos para tentar de novo.` and a `Retry-After` header with the whole seconds left, rounded up, without calling the ERP. Before claiming the order, it SHALL search the ERP orders by the reference. Only when that search succeeds and lists no order with the reference SHALL it read the customer and its titles from the ERP as a submission does: a customer the ERP has blocked, inactive, with an overdue title or no longer has SHALL answer 409 `customer-not-eligible` with `reasons` (`CUSTOMER_BLOCKED`, `CUSTOMER_INACTIVE`, `OVERDUE_RECEIVABLES`, `CUSTOMER_NOT_FOUND`); a customer the ERP assigns to another seller SHALL answer 403; a failed read SHALL answer 503 without a type; in each case the order SHALL not change. When the search finds the order or fails, it SHALL not read the customer: it SHALL adopt the order found under the same rule as an uncertain answer, or record the failed search as SEND_ERROR. It SHALL not check the credit limit or the prices again. It SHALL then resend the stored content with the same key, without searching the ERP a second time, and answer like a submission. It SHALL share the submission limit of 10 calls per minute per user.

#### Scenario: Retry after an outage

- **WHEN** the owner retries, 30 seconds after the failure, a SEND_ERROR order that the ERP does not list, even though the local price or customer status changed meanwhile
- **THEN** the ERP orders are searched once, the ERP customer and titles are read, one order request is made with the same key and a byte-identical body, and the order becomes SENT

#### Scenario: Wait after a failure

- **WHEN** the owner retries a SEND_ERROR order 0, 10 or 29.999 seconds after the failure
- **THEN** the API returns 409 `order-being-sent` with `Retry-After` 30, 20 or 1, the ERP is not called and the order is unchanged
- **AND** the same retry 30 seconds after the failure is accepted

#### Scenario: Customer no longer eligible in the ERP

- **WHEN** the owner retries a SEND_ERROR order whose customer the ERP now has as blocked, inactive, overdue or missing
- **THEN** the API returns 409 `customer-not-eligible` with the reasons, no order is posted and the order stays SEND_ERROR

#### Scenario: Order already in the ERP while the customer changed

- **WHEN** the owner retries a SEND_ERROR order that the ERP already holds with the same content, and the ERP now has the customer blocked, overdue or with another seller
- **THEN** the customer is not read, nothing is posted, the API returns 200 with the ERP number and the order becomes SENT

#### Scenario: Refuse a retry that is not allowed

- **WHEN** a retry has no session, another role, another seller, an owner who lost the customer or has no seller code, an unknown id, a malformed id or a body with any field
- **THEN** the API returns respectively 401, 403, 403, 403, 403, 404, 400 and 400, without calling the ERP or changing the order

#### Scenario: Refuse a repeated delivery

- **WHEN** a SENT order is submitted or retried again
- **THEN** the API returns 409 `order-not-draft` or `order-not-retryable`, the ERP is not called and the number is unchanged

#### Scenario: Respect an attempt in progress

- **WHEN** a retry arrives for an order SENDING for less than 2 minutes
- **THEN** the API returns 409 `order-being-sent` and nothing changes

#### Scenario: Take over a stuck delivery

- **WHEN** a retry arrives for an order SENDING for more than 2 minutes
- **THEN** history records SENDING to SEND_ERROR, with the system note, then SEND_ERROR to SENDING, the ERP is searched before any post, and two concurrent take-overs make at most one order request

#### Scenario: Limit retries

- **WHEN** a seller makes an 11th submission or retry within one minute
- **THEN** the API returns 429 before any ERP call

#### Scenario: Delivery not configured

- **WHEN** the ERP delivery is not configured or `ERP_ORDER_WRITES` is off
- **THEN** a submission returns 503 and keeps DRAFT, and a retry returns 503 and keeps SEND_ERROR

### Requirement: A superseded attempt does not overwrite a newer one

A refusal or failure from an attempt whose claim was taken over SHALL write nothing and SHALL be reported as a failed send. A proven acceptance SHALL still mark the order SENT, with a single SENT history entry. An acceptance of an order that is no longer SENDING or SEND_ERROR (for example returned to DRAFT by a newer attempt) SHALL write nothing, SHALL be reported as a failed send and SHALL write one error log with code `ORDER_ERP_ACCEPTED_UNTRACKED`, the order id and the ERP number only.

#### Scenario: Slow attempt ends after a take-over

- **WHEN** a superseded attempt receives 503 or 422
- **THEN** the order and history of the newer claim are unchanged

#### Scenario: Slow attempt succeeds after a take-over

- **WHEN** a superseded attempt receives the ERP acceptance
- **THEN** the order ends SENT with that number and one SENT history entry

### Requirement: The ERP values prevail

When the ERP unit prices or total differ from the portal's, the order SHALL be SENT and SHALL hold the ERP unit prices and total, with products and quantities unchanged, the history note `O ERP aplicou preços diferentes dos do portal; os valores do pedido foram atualizados.` and a warning log without figures, and the 200 answer SHALL carry `valuesChanged` true so that the seller is told. Equal values, and an answer about an order another attempt already stored, SHALL carry `valuesChanged` false; equal values SHALL leave a null note and no warning.

#### Scenario: ERP applies another price

- **WHEN** the ERP accepts the order with a different unit price and total in cents
- **THEN** the order is SENT with the ERP values, the Portuguese note and one warning log, and the answer has `valuesChanged` true

### Requirement: Approved orders use the same delivery

A financial approval SHALL deliver the order, on behalf of the approver, under the same single-delivery and outcome rules as a submission. The approval and the entry into SENDING SHALL be one atomic step, so no order is left APPROVED waiting to be sent.

#### Scenario: Deliver an approved order once

- **WHEN** an AWAITING_FINANCE order is approved twice at the same time
- **THEN** one order request is made and history records AWAITING_FINANCE to APPROVED to SENDING to SENT with the approver

### Requirement: Delivery never exposes the ERP key or bodies

Responses and logs of any delivery failure SHALL contain neither the ERP key, the ERP address nor an ERP body, and logs SHALL carry no customer code, product code or price.

#### Scenario: Failures with logging on

- **WHEN** the order request or the search fails in any classified way
- **THEN** neither the logs nor the response contain the key or the upstream body
