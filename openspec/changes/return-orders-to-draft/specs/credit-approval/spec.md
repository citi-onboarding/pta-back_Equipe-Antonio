## MODIFIED Requirements

### Requirement: Finance queue

`GET /api/v1/finance-queue` SHALL return 200 `{"orders":[...]}` with every order in AWAITING_FINANCE and no other, ordered by the time it was forwarded, oldest first, then by id, without pagination or filters. Each item SHALL hold exactly `id`, `customer` (`code`, `companyName`), `seller` (the seller code stored on the order), `totalCents`, `creditLimitCents`, `availableCents`, `exceedsCents`, `exceedsBasisPoints`, `withinApprovalCeiling`, `justification` and `forwardedAt` (ISO 8601 UTC). `justification` and `forwardedAt` SHALL come from the latest change of the order into AWAITING_FINANCE. `availableCents` SHALL be the locally synchronized credit limit minus the customer's unpaid synchronized receivables issued since the receivables coverage start, as a submission counts them, minus the customer's other orders in transit, as defined for submission, in integer cents and possibly negative. `exceedsCents` SHALL be the greater of zero and `totalCents` minus `availableCents`. The queue SHALL expose the synchronized limit and apply the same ceiling calculation as approval. The queue SHALL not call the ERP.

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

#### Scenario: Queue ceiling fields

- **WHEN** finance reads waiting orders with a limit of 10,000,000 cents and an excess of 1,500,000 or 3,200,000 cents
- **THEN** the queue includes the limit and order total and returns 1500 basis points with `withinApprovalCeiling` true, or 3200 with false, respectively

### Requirement: Approval rechecks the portfolio and the customer

`POST /api/v1/orders/{id}/approve` SHALL accept a UUID and an optional JSON body with only an optional `authorizedBy`, a text of 1 to 120 characters after trimming and without NUL; a body of another media type SHALL answer 415. It SHALL accept only an order in AWAITING_FINANCE: SENDING SHALL answer 409 `order-being-sent`, any other status 409 `order-not-awaiting-finance`, and an unknown id 404. When order delivery is not configured or `ERP_ORDER_WRITES` is off it SHALL answer 503 without a type. The creator of the order SHALL still be a SELLER holding the customer: when the creator is no longer a SELLER with a seller code, or the synchronized customer or the ERP assigns another seller, the approval SHALL answer 409 `customer-not-eligible` with `reasons` `["CUSTOMER_TRANSFERRED"]`. It SHALL read the customer and its titles from the ERP as a submission does: a customer that is blocked, inactive, has an overdue title or is missing SHALL answer 409 `customer-not-eligible` with `reasons` (`CUSTOMER_BLOCKED`, `CUSTOMER_INACTIVE`, `OVERDUE_RECEIVABLES`, `CUSTOMER_NOT_FOUND`); a failed read SHALL answer 503 without a type. It SHALL check the approval ceiling under the requirement below and SHALL not reprice the order. Every refused approval SHALL leave the order in AWAITING_FINANCE, add no history entry and post no order.

#### Scenario: Customer no longer eligible

- **WHEN** at approval the ERP has the customer blocked, inactive, with an unpaid title in coverage due yesterday, or answers that it does not exist
- **THEN** the API returns 409 `customer-not-eligible` with the matching reason, the order stays AWAITING_FINANCE, no history entry is added and no order is posted

#### Scenario: Title due today and limit still exceeded

- **WHEN** the customer has a title due today and the order still exceeds the available limit by at most 20% of the credit limit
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

### Requirement: An approval happens once

Concurrent decisions on one order SHALL result in exactly one of them. A lost approval SHALL not post an order and SHALL answer 409 `order-being-sent` when the order is SENDING and 409 `order-not-awaiting-finance` otherwise. Approval SHALL share the limit of 10 calls per minute per user with submission, retry and return to draft, answering 429 before any ERP call.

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

- **WHEN** a user makes an 11th submission, retry, return to draft or approval within one minute
- **THEN** the API returns 429 before any ERP call

### Requirement: Reject a waiting order

`POST /api/v1/orders/{id}/reject` SHALL accept a UUID and a body with only `reason`, a text of 10 to 500 characters after trimming and without NUL; a body of another media type SHALL answer 415. For an order in AWAITING_FINANCE it SHALL move the order to REJECTED and answer 200 `{"status":"REJECTED"}`, recording in one atomic step the change with the trimmed reason as note, the user and the server time, which the order detail shows to the seller. Any other status SHALL answer 409 `order-not-awaiting-finance` and an unknown id 404, changing nothing. Rejection SHALL not call the ERP and SHALL work whether or not order delivery is configured. While an order is REJECTED it SHALL not be approved, submitted, retried or forwarded. Its owner SHALL be able to return it under the order-draft rules. An AWAITING_FINANCE order over the approval ceiling SHALL still be rejectable.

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
- **THEN** it lists the four operations with their schemas, statuses and problem types, including the ceiling conflict and queue figures

## ADDED Requirements

### Requirement: Enforce the approval ceiling

An approval SHALL require a positive credit limit. With a non-positive limit, the percentage SHALL be null and approval SHALL be refused, even when the calculated excess is zero. With a positive limit and zero excess, the calculated percentage SHALL be zero. Positive excess SHALL be accepted only when it is at most 20% of the positive limit. Otherwise the percentage SHALL be in basis points rounded up from the excess divided by the limit. The ceiling SHALL use the exact cent values.

After checking order eligibility to request approval and that delivery is configured, the API SHALL apply the ceiling to synchronized queue figures before any ERP request. If that passes, it SHALL recheck against the live ERP limit and titles and the currently committed other orders in transit as part of the same serialized approval decision. Either failure SHALL produce 409 `order-over-approval-ceiling` with `creditLimitCents`, `totalCents`, `exceedsCents` and nullable `exceedsBasisPoints`. The order SHALL remain AWAITING_FINANCE, with no added history and no ERP order post.

#### Scenario: Exact boundary and rounding

- **WHEN** a 10,000,000-cent limit has an excess of 1,500,000, 2,000,000 or 2,000,001 cents
- **THEN** the corresponding excess is 1500, 2000 or 2001 basis points and only the last fails the ceiling
- **AND** against a limit of 3 cents, an excess of 1 cent is 3334 basis points and fails
- **AND** no excess is reported as negative, and a zero or negative limit with no excess produces null basis points and refuses approval

#### Scenario: Synchronized pre-check

- **WHEN** finance approves an order exactly 20% over the limit in both sources
- **THEN** the order can be sent
- **AND** one cent more or a zero limit with positive excess in the synchronized figures returns the ceiling problem without any ERP request, and the order can still be rejected

#### Scenario: Concurrent commitment changes the decision

- **WHEN** an order is 15% over according to the synchronized figures and a sibling delivery enters transit between the pre-check and the approval decision, raising the excess above 20%
- **THEN** the live recheck returns the ceiling problem, leaves the order AWAITING_FINANCE and posts no order

#### Scenario: An approval cannot act on a new forwarding

- **WHEN** an approval is in progress and the order is rejected, returned to draft and forwarded again before the approval decision
- **THEN** the previous approval returns 409 `order-not-awaiting-finance`, creates no approval history, and does not send the new version to the ERP
- **AND** the new forwarding remains available for a fresh financial decision
