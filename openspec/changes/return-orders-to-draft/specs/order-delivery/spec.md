## MODIFIED Requirements

### Requirement: Retry of a failed or stuck delivery

`POST /api/v1/orders/{id}/retry` SHALL accept a UUID and no body field. Only the authenticated SELLER who owns the order, with the customer still in the seller's portfolio, SHALL use it. It SHALL accept an order in SEND_ERROR only after the later of 30 seconds since failure and any valid ERP 429 POST `Retry-After` deadline, counted for at most 24 hours, or in SENDING for more than 2 minutes, recording a take-over as SENDING to SEND_ERROR to SENDING, the first entry with the note `Registrado pelo sistema: o envio anterior ficou sem resposta e foi retomado.` and the second with a null note. A SEND_ERROR before that later deadline SHALL answer 409 `order-being-sent` with the detail `Aguarde alguns segundos para tentar de novo.`, or `Aguarde cerca de N minutos para tentar de novo.` when more than 60 seconds are left (N the minutes left, rounded up), and a `Retry-After` header with the whole seconds left, rounded up, without calling the ERP. Before claiming the order, it SHALL search the ERP orders by the reference. Only when that search succeeds and lists no order with the reference SHALL it read the customer and its titles from the ERP as a submission does: a customer the ERP has blocked, inactive, with an overdue title or no longer has SHALL answer 409 `customer-not-eligible` with `reasons` (`CUSTOMER_BLOCKED`, `CUSTOMER_INACTIVE`, `OVERDUE_RECEIVABLES`, `CUSTOMER_NOT_FOUND`); a customer the ERP assigns to another seller SHALL answer 403; a failed read SHALL answer 503 without a type; in each case the order SHALL not change. When the search finds the order or fails, it SHALL not read the customer: it SHALL adopt the order found under the same rule as an uncertain answer, or record the failed search as SEND_ERROR. It SHALL not check the credit limit or the prices again. It SHALL then resend the stored content with the same key, without searching the ERP a second time, and answer like a submission. It SHALL share the submission limit of 10 calls per minute per user. A return to draft is a separate operation and SHALL leave delivery only under the confirmed-absence requirement below.

#### Scenario: Retry after an outage

- **WHEN** the owner retries, 30 seconds after a failure with no longer ERP wait, a SEND_ERROR order that the ERP does not list, even though the local price or customer status changed meanwhile
- **THEN** the ERP orders are searched once, the ERP customer and titles are read, one order request is made with the same key and a byte-identical body, and the order becomes SENT

#### Scenario: Wait after a failure

- **WHEN** the owner retries a SEND_ERROR order 0, 10 or 29.999 seconds after the failure
- **THEN** the API returns 409 `order-being-sent` with `Retry-After` 30, 20 or 1, the ERP is not called and the order is unchanged
- **AND** the same retry 30 seconds after the failure is accepted when no later ERP wait applies

#### Scenario: ERP POST asks for a longer wait

- **WHEN** an ERP order POST returns 429 with `Retry-After` of 3600 seconds and the seller retries after 31 seconds, including on another service instance
- **THEN** the API returns 409 `order-being-sent` with `Retry-After` representing the remaining advertised wait, makes no ERP read or POST, and keeps SEND_ERROR and its history unchanged
- **AND** one millisecond before the advertised deadline the API still returns 409 with `Retry-After` 1, and exactly at the deadline the retry is accepted, as the 30-second wait is
- **AND** after the full advertised wait, a permitted retry searches the ERP before any new POST and uses the same idempotency key and a byte-identical body
- **AND** the detail of that 409 is `Aguarde cerca de 60 minutos para tentar de novo.`
- **AND** an absent or invalid `Retry-After`, or a date the database cannot store, leaves the existing 30-second minimum unchanged

#### Scenario: ERP POST asks for more than 24 hours

- **WHEN** an ERP order POST returns 429 with a valid `Retry-After` of 10 years
- **THEN** the stored wait ends 24 hours after the failure: one millisecond before it a retry returns 409 with `Retry-After` 1 and no ERP call, and exactly at it the retry searches the ERP and makes one POST
- **AND** a `Retry-After` that ends past year 9999 is still invalid, checked before the 24-hour cap, and keeps the 30-second minimum

#### Scenario: Customer no longer eligible in the ERP

- **WHEN** the owner retries a SEND_ERROR order whose customer the ERP now has as blocked, inactive, overdue or missing
- **THEN** the API returns 409 `customer-not-eligible` with the reasons, no order is posted and the order stays SEND_ERROR

#### Scenario: Order already in the ERP while the customer changed

- **WHEN** the owner retries a SEND_ERROR order that the ERP already holds with the same content, and the ERP now has the customer blocked, overdue or with another seller
- **THEN** the customer is not read, nothing is posted, the API returns 200 with the ERP number and the order becomes SENT

#### Scenario: Refuse a retry that is not allowed

- **WHEN** a retry has no session, another role, another seller who does not hold the customer, a seller who holds the customer but did not create the order, an owner who lost the customer or has no seller code, an unknown id, a malformed id or a body with any field
- **THEN** the API returns respectively 401, 403, 404, 403, 403, 403, 404, 400 and 400, without calling the ERP or changing the order
- **AND** the answer to the other seller has the same body as the answer to an unknown id (ADR-0036)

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

## ADDED Requirements

### Requirement: Confirm ERP absence before returning a failed or stuck delivery

Only an authenticated SELLER currently holding the customer in their portfolio SHALL return a SEND_ERROR or SENDING order. Changing portfolio SHALL grant this operation to the current seller and deny it with 403 to the former seller who created the order, who still reads it, and with 404 to a seller who cannot read it (ADR-0036). The creator SHALL remain the same. A customer that became blocked SHALL still be eligible for this operation. If delivery is not configured the API SHALL answer 503. SENDING for at most two minutes or SEND_ERROR before the later of 30 seconds and a valid ERP 429 POST `Retry-After` deadline SHALL produce 409 `order-being-sent` before contacting the ERP, with `Retry-After` rounded up to whole seconds for SEND_ERROR.

The ERP search SHALL use the stable order reference and the same first-send anchor as retry. A failed search SHALL return 409 `order-erp-presence-unknown`; any returned order SHALL cause 409 `order-in-erp`. Only a successful empty search SHALL permit a return. A stale SENDING order SHALL first record SENDING to SEND_ERROR with the existing takeover note. SEND_ERROR to DRAFT SHALL record the confirmation that the order is absent from the ERP. The return SHALL never post an order to the ERP. A later submission SHALL reconcile the reference again before posting.

#### Scenario: Transferred or blocked customer

- **WHEN** the active portfolio seller returns a SEND_ERROR order at least 30 seconds old and the ERP returns no match, including when the customer became blocked or was transferred
- **THEN** the return succeeds with an audited SEND_ERROR to DRAFT transition by that seller, and its amount leaves in-transit credit
- **AND** after a transfer the former creator receives 403, and a successful return does not reassign the creator

#### Scenario: Search failure or match

- **WHEN** the ERP search fails or lists one or more orders with the reference
- **THEN** the API returns 409 `order-erp-presence-unknown` or 409 `order-in-erp` respectively without changing the order, adding history or posting an order
- **AND** an eligible retry of the return after a successful empty search can succeed

#### Scenario: Respect the wait windows and preserve reconciliation

- **WHEN** the seller tries at 0 or 29.999 seconds after failure, or exactly two minutes after SENDING
- **THEN** the API returns 409 without calling the ERP, with `Retry-After` of 30 or 1 for the two SEND_ERROR cases
- **AND** for SENDING at two minutes and one millisecond with an empty ERP search, it records SENDING to SEND_ERROR to DRAFT, and the next submit searches before posting

#### Scenario: Return cannot bypass an ERP POST wait

- **WHEN** the ERP POST returned 429 with `Retry-After: 3600` and the current seller tries to return the SEND_ERROR order after 31 seconds
- **THEN** the API returns 409 `order-being-sent` with the remaining `Retry-After`, makes no ERP read, and leaves the order and history unchanged
- **AND** after the advertised wait, a permitted return still requires a successful empty ERP search before moving to DRAFT
