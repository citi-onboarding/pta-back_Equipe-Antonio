## MODIFIED Requirements

### Requirement: One delivery at a time

An order SHALL enter SENDING only from DRAFT, SEND_ERROR, AWAITING_FINANCE (through APPROVED, by a financial approval) or a stale SENDING, through a conditional transition recorded atomically with its history. A request that loses this transition SHALL change nothing and SHALL not call the ERP; a submission or retry that loses it SHALL receive 409 of type `order-being-sent` with the detail `Este pedido já está sendo enviado.`.

#### Scenario: Two submissions at the same time

- **WHEN** two submissions of the same draft arrive at the same time
- **THEN** exactly one ERP order request is made, one response is 200 and the other is 409 `order-being-sent`
- **AND** history holds one DRAFT to SENDING transition

#### Scenario: Two retries at the same time

- **WHEN** two retries of the same SEND_ERROR order arrive at the same time
- **THEN** at most one ERP order request is made, one response is 200 and the other is 409 `order-being-sent`

### Requirement: Approved orders use the same delivery

A financial approval SHALL deliver the order, on behalf of the approver, under the same single-delivery and outcome rules as a submission. The approval and the entry into SENDING SHALL be one atomic step, so no order is left APPROVED waiting to be sent.

#### Scenario: Deliver an approved order once

- **WHEN** an AWAITING_FINANCE order is approved twice at the same time
- **THEN** one order request is made and history records AWAITING_FINANCE to APPROVED to SENDING to SENT with the approver
