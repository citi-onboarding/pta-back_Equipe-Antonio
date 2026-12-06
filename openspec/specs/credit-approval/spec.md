# credit-approval Specification

## Purpose

Lets a seller ask finance to approve an order blocked by the credit limit, and lets finance or the sales manager approve or reject it, with every step recorded.

## Requirements

### Requirement: Forward a credit-blocked order to finance

`POST /api/v1/orders/{id}/forward` SHALL accept a UUID and a body with only `justification`, a text of 10 to 500 characters after trimming and without the NUL character; a body of another media type SHALL answer 415. For an order in CREDIT_BLOCKED it SHALL move the order to AWAITING_FINANCE and answer 200 `{"status":"AWAITING_FINANCE"}`, recording in one atomic step the change CREDIT_BLOCKED to AWAITING_FINANCE with the trimmed justification as note, the seller and the server time. Any other status SHALL answer 409 of type `order-not-forwardable` and change nothing, so an order blocked for anything other than the limit alone, which stays DRAFT, cannot be forwarded. Of two simultaneous forwards of one order exactly one SHALL succeed. Forwarding SHALL not call the ERP and SHALL work whether or not order delivery is configured.

#### Scenario: Forward a limit-only block

- **WHEN** the owner forwards an order that a submission blocked only by the limit, with a justification padded with spaces
- **THEN** the API returns 200 `{"status":"AWAITING_FINANCE"}`, the order is AWAITING_FINANCE and history records CREDIT_BLOCKED to AWAITING_FINANCE by the seller with the trimmed text and the server time
- **AND** the forward makes no ERP call

#### Scenario: Refuse a justification or request that is invalid

- **WHEN** the justification has 9 characters after trimming, only spaces, 501 characters, is missing, is not a text or contains NUL, the body is missing or has another field such as `totalCents`, or the id is not a UUID
- **THEN** the API returns 400 and the order and its history do not change
- **AND** a body that is not JSON returns 415
- **AND** justifications of exactly 10 and exactly 500 characters are accepted

#### Scenario: Refuse a block that is not only the limit

- **WHEN** the owner forwards a draft whose submission was blocked for an overdue title, for a blocked customer, or for an overdue title together with the limit
- **THEN** the API returns 409 `order-not-forwardable` and the order stays DRAFT

#### Scenario: Refuse another status

- **WHEN** the owner forwards an order in any status other than CREDIT_BLOCKED
- **THEN** the API returns 409 `order-not-forwardable` and no history entry is added

#### Scenario: Two forwards at the same time

- **WHEN** two forwards of the same CREDIT_BLOCKED order arrive at the same time
- **THEN** one returns 200, the other 409 `order-not-forwardable`, and history holds one forwarding entry

### Requirement: Only the owning seller forwards

Only the authenticated SELLER who created the order, with a seller code and with the customer still in the seller's portfolio, SHALL forward it. A refused forward SHALL change nothing.

#### Scenario: Refuse who may not forward

- **WHEN** a forward has no session, comes from MANAGER, FINANCE or ADMIN, from another seller, from an owner without a seller code or who lost the customer, or names an unknown id
- **THEN** the API returns respectively 401, 403, 403, 403, 403 and 404, and the order and history do not change

### Requirement: Finance queue

`GET /api/v1/finance-queue` SHALL return 200 `{"orders":[...]}` with every order in AWAITING_FINANCE and no other, ordered by the time it was forwarded, oldest first, then by id, without pagination or filters. Each item SHALL hold exactly `id`, `customer` (`code`, `companyName`), `seller` (the seller code stored on the order), `totalCents`, `availableCents`, `exceedsCents`, `justification` and `forwardedAt` (ISO 8601 UTC). `justification` and `forwardedAt` SHALL come from the latest change of the order into AWAITING_FINANCE. `availableCents` SHALL be the locally synchronized credit limit minus the customer's unpaid synchronized receivables issued since the receivables coverage start, as a submission counts them, minus the customer's other orders in transit, as defined for submission, in integer cents and possibly negative. `exceedsCents` SHALL be the greater of zero and `totalCents` minus `availableCents`. The queue SHALL not call the ERP.

#### Scenario: Show how much an order exceeds the limit

- **WHEN** FINANCE reads the queue holding an order of 2680000 cents whose customer has 2500000 cents available after unpaid titles and an order in transit without a title
- **THEN** the item has `availableCents` 2500000, `exceedsCents` 180000, the stored seller, the justification and the time it was forwarded
- **AND** an order in transit whose ERP number is the order of a synchronized title is not counted twice and a CREDIT_BLOCKED order is not counted

#### Scenario: Negative available and no excess

- **WHEN** a queued customer owes more than the limit, or a queued order now fits in the available limit
- **THEN** `availableCents` is returned negative in the first case and `exceedsCents` is 0 in the second

#### Scenario: Only waiting orders, oldest first

- **WHEN** orders exist in every status, with several in AWAITING_FINANCE forwarded at different and at equal times
- **THEN** only the waiting ones are listed, oldest `forwardedAt` first and ties by id
- **AND** with none waiting the answer is `{"orders":[]}`

### Requirement: Only finance and the manager decide

The finance queue, approval and rejection SHALL be allowed only to authenticated FINANCE and MANAGER users, checked before the request is validated. Nobody SHALL approve an order they created, whatever their current role. None of these operations SHALL read an amount, price or total from the request.

#### Scenario: Refuse who may not decide

- **WHEN** the queue, an approval or a rejection is requested without a session, or by SELLER (the owner or another) or ADMIN, even with an invalid id or body
- **THEN** the API returns 401 or 403, makes no ERP call and changes nothing

#### Scenario: Never approve an own order

- **WHEN** a user who created an order and is now MANAGER approves it
- **THEN** the API returns 403, makes no ERP call and changes nothing

### Requirement: Approval rechecks the portfolio and the customer

`POST /api/v1/orders/{id}/approve` SHALL accept a UUID and an optional JSON body with only an optional `authorizedBy`, a text of 1 to 120 characters after trimming and without NUL; a body of another media type SHALL answer 415. It SHALL accept only an order in AWAITING_FINANCE: SENDING SHALL answer 409 `order-being-sent`, any other status 409 `order-not-awaiting-finance`, and an unknown id 404. When order delivery is not configured or `ERP_ORDER_WRITES` is off it SHALL answer 503 without a type. The creator of the order SHALL still be a SELLER holding the customer: when the creator is no longer a SELLER with a seller code, or the synchronized customer or the ERP assigns another seller, the approval SHALL answer 409 `customer-not-eligible` with `reasons` `["CUSTOMER_TRANSFERRED"]`. It SHALL read the customer and its titles from the ERP as a submission does: a customer that is blocked, inactive, has an overdue title or is missing SHALL answer 409 `customer-not-eligible` with `reasons` (`CUSTOMER_BLOCKED`, `CUSTOMER_INACTIVE`, `OVERDUE_RECEIVABLES`, `CUSTOMER_NOT_FOUND`); a failed read SHALL answer 503 without a type. It SHALL not check the credit limit or the prices. Every refused approval SHALL leave the order in AWAITING_FINANCE, add no history entry and post no order.

#### Scenario: Customer no longer eligible

- **WHEN** at approval the ERP has the customer blocked, inactive, with an unpaid title in coverage due yesterday, or answers that it does not exist
- **THEN** the API returns 409 `customer-not-eligible` with the matching reason, the order stays AWAITING_FINANCE, no history entry is added and no order is posted

#### Scenario: Title due today and limit still exceeded

- **WHEN** the customer has a title due today and the order still exceeds the available limit
- **THEN** the approval is accepted

#### Scenario: Customer transferred

- **WHEN** the customer left the creator's portfolio in the portal, only in the ERP or while the approval was being decided, or the creator lost the seller code
- **THEN** the API returns 409 `customer-not-eligible` with `reasons` `["CUSTOMER_TRANSFERRED"]`, the order stays AWAITING_FINANCE and no order is posted
- **AND** a portfolio change known to the portal is refused without reading the ERP, and the titles are not read when the ERP assigns another seller
- **AND** the order can still be rejected

#### Scenario: ERP or delivery unavailable

- **WHEN** an ERP read fails at approval, or order delivery is not configured
- **THEN** the API returns 503 without a type, the order does not change and no order is posted
- **AND** with delivery not configured the ERP is not read, while forwarding, the queue and rejection still work

#### Scenario: Refuse an invalid approval request

- **WHEN** `authorizedBy` has 121 characters, is empty, only spaces, not a text or contains NUL, the body has another field such as `totalCents`, the id is not a UUID, or the body is not JSON
- **THEN** the API returns 400, or 415 for the media type, and nothing is posted or changed
- **AND** an `authorizedBy` of 120 characters is accepted

### Requirement: An approved order is delivered to the ERP

An accepted approval SHALL record, in one atomic step, AWAITING_FINANCE to APPROVED with the trimmed `authorizedBy` or no note, then APPROVED to SENDING with no note, both by the approver and with the server time, so that no order remains APPROVED without being sent. It SHALL then deliver the order under the order-delivery rules, with the order id as idempotency key, recording the outcome by the approver, and answer 200 `{"status":"SENT","erpOrderNumber":n,"valuesChanged":b}`, 422 `order-refused-by-erp` or 503 `order-send-failed`. When the ERP prices differ, the ERP values SHALL prevail. A failed delivery SHALL leave SEND_ERROR, which the owning seller retries.

#### Scenario: Approve with who authorized

- **WHEN** FINANCE approves a waiting order with `authorizedBy` "Diretoria – fulano"
- **THEN** exactly one ERP order request is made with the order id as key and reference and no price, and the API returns 200 with the ERP number
- **AND** history records AWAITING_FINANCE to APPROVED with that note, APPROVED to SENDING and SENDING to SENT, all by the finance user, and the owner reads them with the role FINANCE

#### Scenario: Manager approves without a body

- **WHEN** MANAGER approves a waiting order without a body
- **THEN** the order is sent and the approval entry has no note

#### Scenario: ERP applies another price

- **WHEN** the ERP accepts an approved order with other prices
- **THEN** the API returns 200 with `valuesChanged` true, the stored values are replaced and history says so

#### Scenario: ERP refuses a product

- **WHEN** the ERP refuses a product of an approved order
- **THEN** the API returns 422 `order-refused-by-erp` and the order is DRAFT with the reason
- **AND** it can be blocked, forwarded and approved again, and the ERP orders are searched before the new post

#### Scenario: Delivery fails after the approval

- **WHEN** the ERP order request is uncertain and the search finds nothing
- **THEN** the API returns 503 `order-send-failed` and history ends APPROVED to SENDING to SEND_ERROR by the approver
- **AND** a second approval returns 409 `order-not-awaiting-finance`, and the owner's retry 30 seconds later sends it with the same key without checking the limit

#### Scenario: Approval cannot be recorded

- **WHEN** either approval history entry cannot be stored
- **THEN** the API returns 500, the order stays AWAITING_FINANCE with no new entry and nothing is posted

### Requirement: An approval happens once

Concurrent decisions on one order SHALL result in exactly one of them. A lost approval SHALL not post an order and SHALL answer 409 `order-being-sent` when the order is SENDING and 409 `order-not-awaiting-finance` otherwise. Approval SHALL share the limit of 10 calls per minute per user with submission and retry, answering 429 before any ERP call.

#### Scenario: Two approvals at the same time

- **WHEN** two approvals of the same order arrive at the same time
- **THEN** one returns 200 and the other 409, with exactly one ERP order request and one APPROVED entry

#### Scenario: Approve again later

- **WHEN** an order already approved and sent is approved again
- **THEN** the API returns 409 `order-not-awaiting-finance` without any ERP call

#### Scenario: Approval and rejection at the same time

- **WHEN** an approval and a rejection of the same order arrive at the same time
- **THEN** exactly one succeeds and history matches it

#### Scenario: Limit approvals

- **WHEN** a user makes an 11th submission, retry or approval within one minute
- **THEN** the API returns 429 before any ERP call

### Requirement: Approval counts against concurrent submissions

The approval step SHALL run one after the other with submissions of the same customer, so that an approved order is counted as in transit by every later credit decision.

#### Scenario: Submission while an approved order is being sent

- **WHEN** another draft of the same customer is submitted while an approved order's ERP request is still open
- **THEN** the approved order is counted as in transit and the draft is blocked by the limit

#### Scenario: Customer decision in progress

- **WHEN** another credit decision of the same customer is being committed
- **THEN** the approval is committed only after it ends

### Requirement: Reject a waiting order

`POST /api/v1/orders/{id}/reject` SHALL accept a UUID and a body with only `reason`, a text of 10 to 500 characters after trimming and without NUL; a body of another media type SHALL answer 415. For an order in AWAITING_FINANCE it SHALL move the order to REJECTED and answer 200 `{"status":"REJECTED"}`, recording in one atomic step the change with the trimmed reason as note, the user and the server time, which the order detail shows to the seller. Any other status SHALL answer 409 `order-not-awaiting-finance` and an unknown id 404, changing nothing. Rejection SHALL not call the ERP and SHALL work whether or not order delivery is configured. A rejected order SHALL not be approved, submitted, retried or forwarded.

#### Scenario: Reject with a reason

- **WHEN** MANAGER or FINANCE rejects a waiting order with a reason
- **THEN** the API returns 200 `{"status":"REJECTED"}`, history records AWAITING_FINANCE to REJECTED with the trimmed reason and the user, and the owning seller reads it in the order detail
- **AND** no ERP call is made

#### Scenario: Refuse an invalid or late rejection

- **WHEN** the reason has 9 or 501 characters, is missing or the body has another field, the id is unknown, the order is in another status or was already rejected
- **THEN** the API returns respectively 400, 400, 400, 404, 409 `order-not-awaiting-finance` and 409 `order-not-awaiting-finance`, changing nothing

#### Scenario: Rejection cannot be recorded

- **WHEN** the rejection entry cannot be stored
- **THEN** the order stays AWAITING_FINANCE

#### Scenario: A rejected order is final

- **WHEN** a rejected order is approved, submitted, retried or forwarded
- **THEN** each is refused with 409 and nothing changes

### Requirement: Decisions are documented and private

The API contract SHALL describe the four operations with their requests, answers and problem types. Logs and error answers of forwarding, approval and rejection SHALL contain no justification, reason, `authorizedBy`, ERP key or ERP body.

#### Scenario: Failures with logging on

- **WHEN** a forward, approval or rejection fails
- **THEN** neither the logs nor the answer contain the sent text, the ERP key or an ERP body

#### Scenario: Generated contract

- **WHEN** the API contract is generated
- **THEN** it lists the four operations with their schemas, statuses and problem types
