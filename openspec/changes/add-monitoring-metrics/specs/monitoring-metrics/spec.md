## Purpose

Gives the sales manager monthly aggregate indicators that show whether the portal reduces retyping and whether triage and churn contacts produce results, each with its coverage, so missing data is never shown as a true zero.

## ADDED Requirements

### Requirement: Monitoring metrics access

The system SHALL serve the monitoring metrics only to an authenticated MANAGER. It MUST answer 401 without a valid session and 403 to SELLER, FINANCE and ADMIN, before reading any data.

#### Scenario: Other roles are refused (T10)

- **WHEN** a SELLER, a FINANCE or an ADMIN user asks for the monitoring metrics
- **THEN** the system answers 403 with a problem body and no metric

#### Scenario: Anonymous request (T10)

- **WHEN** a request without a valid session asks for the monitoring metrics
- **THEN** the system answers 401

### Requirement: Period of the metrics

The system SHALL accept an optional period `from` and `to`, each a `YYYY-MM` month on Recife's calendar, and answer one entry per month from `from` to `to` in ascending order. Without a query it MUST answer the last closed month alone. It MUST answer 400 when `from` is after `to`, when the period spans more than 12 months, when `to` is after the current Recife month, when a month is before 2025-01, when a month is malformed, when only one of the two is given, or when the query carries another key. A `to` after the current month answers 400 with the reason `future_month`. The current month SHALL always have coverage `partial`; a closed month SHALL have coverage `complete`.

#### Scenario: Default period is the last closed month (T14)

- **WHEN** the manager asks without a query on 2026-12-09 in Recife
- **THEN** the answer has `from` and `to` equal to `2026-11` and one month entry, `2026-11`, with coverage `complete`

#### Scenario: Two months in order (T05)

- **WHEN** the manager asks for `from=2026-11&to=2026-12` during December 2026
- **THEN** the answer lists `2026-11` (complete) and then `2026-12` (partial)

#### Scenario: Invalid periods (T10)

- **WHEN** the manager asks with `from` after `to`, a 13-month period, a `to` after the current month, `from=2024-12`, a malformed month, only `from`, or an extra query key
- **THEN** the system answers 400 with a validation problem and reads no data

### Requirement: Recife months

The system SHALL attribute every event to the Recife calendar month of its instant (UTC−3), and every billed title to the month of its issue date.

#### Scenario: Late evening of the last day of a month (T05)

- **WHEN** an order is confirmed by the ERP at 2026-11-30T23:30 Recife time (2026-12-01T02:30Z)
- **THEN** it counts in November 2026 and not in December

### Requirement: Portal orders confirmed in the ERP

For each month the system SHALL report `portalOrders` as the number of distinct portal orders the ERP accepted in that month (an accepted send recorded in the order history). A send repeated after an error MUST count once; an order still sending, with an uncertain send, or only approved MUST NOT count; the number of items or billed titles of an order MUST NOT multiply it. `portalOrders` is always reported for a month the order history covers.

#### Scenario: Ten confirmed orders (T01)

- **WHEN** December has 10 orders with an accepted send
- **THEN** December's `portalOrders` is 10

#### Scenario: Retries, uncertain sends, items and titles (T02)

- **WHEN** one of those orders had a send error, was sent again and was accepted, another order only has a send error, and one accepted order has 3 items and 2 billed titles
- **THEN** December's `portalOrders` is still 10

### Requirement: Share of the ERP orders

For each month the system SHALL report `erpOrders` (the ERP orders counted for the month), `erpOrdersWithPortalReference` (how many of them carry a portal reference), `erpCoverage` (`complete`, `partial` or `unavailable`) and `shareBasisPoints` = floor(`portalOrders` × 10000 ÷ `erpOrders`). `shareBasisPoints` MUST be null, with one `reason`, when the ERP count is missing or partial, when it is 0, when it is smaller than `portalOrders`, or when order sending to the ERP is off now. `portalOrders` MUST be reported in every one of those cases. When several reasons apply, the first in this order wins: `portal_writes_off`, `erp_count_not_started`, `erp_order_listing_unordered`, `erp_order_date_missing`, `erp_count_partial`, `erp_count_zero`, `erp_count_below_portal`. A month is `complete` only when ERP counting started before the month began, the count has reached past the month's end, and no counting problem was recorded for the month; a month that ended before counting started is `unavailable` with `erp_count_not_started` and `erpOrders` null; any other month is `partial`.

#### Scenario: Ten portal orders over twenty ERP orders (T01)

- **WHEN** order sending is on, December has 10 portal orders and a complete ERP count of 20
- **THEN** December has `erpOrders` 20, `erpCoverage` `complete`, `shareBasisPoints` 5000 and `reason` null

#### Scenario: No ERP count (T03)

- **WHEN** order sending is on and no ERP order was counted for a month that ended before counting started
- **THEN** that month has `portalOrders` 10, `erpOrders` null, `erpCoverage` `unavailable`, `shareBasisPoints` null and `reason` `erp_count_not_started`

#### Scenario: ERP count of zero (T03)

- **WHEN** a complete month has an ERP count of 0
- **THEN** `shareBasisPoints` is null with `reason` `erp_count_zero`

#### Scenario: ERP count below the portal count (T03)

- **WHEN** a complete month has 10 portal orders and an ERP count of 8
- **THEN** `shareBasisPoints` is null with `reason` `erp_count_below_portal`

#### Scenario: Partial month (T03)

- **WHEN** the ERP count has not reached past the month's end
- **THEN** `erpCoverage` is `partial`, `shareBasisPoints` is null and `reason` is `erp_count_partial`

#### Scenario: Order sending is off (T14)

- **WHEN** order sending to the ERP is off and a month would otherwise be complete or partial
- **THEN** every month has `shareBasisPoints` null with `reason` `portal_writes_off`, and its counts are still reported

### Requirement: Credit blocks and finance decisions

For each month the system SHALL report `blockedOrders` (distinct orders blocked by the credit limit alone in the month, the only block the order history records; a block with other reasons keeps the draft and is not counted), the finance decisions of the month as events, split by approval or rejection and by the decider's current role (finance or manager), and `decidedOrders` (distinct orders with at least one decision in the month). The answer SHALL also report `pendingFinanceNow`, the orders awaiting finance at the time of the request, apart from the months.

#### Scenario: Block, return to draft and block again (T04)

- **WHEN** one order is blocked, returned to draft and blocked again in December
- **THEN** December's `blockedOrders` is 1

#### Scenario: A block that keeps the draft is not counted (T04)

- **WHEN** in December one order is blocked by the credit limit alone and another submission is refused for an overdue title and stays in draft
- **THEN** December's `blockedOrders` is 1

#### Scenario: Decisions by role and order (T04)

- **WHEN** in December a finance user approves one order, a manager rejects another, and a third order is rejected and, after a return to draft, approved by finance
- **THEN** December reports 2 approvals by finance, 1 rejection by finance, 1 rejection by the manager, 0 approvals by the manager, and `decidedOrders` 3

#### Scenario: Pending stock is not a monthly figure (T04)

- **WHEN** two orders are awaiting finance now, one of them since a previous month
- **THEN** `pendingFinanceNow` is 2 and no month counts them as decisions

### Requirement: Triage corrections

For each month the system SHALL report, for orders made from a PDF whose first exit from draft happened in the month, `orderDrafts`, `orderFieldsExtracted` (2 per extracted line with a product) and `orderFieldsCorrected` (2 when the line's product is no longer in the order, 1 when only its quantity differs, 0 when it is kept). For contract proposals confirmed in the month it SHALL report `contractsMeasured`, `contractFieldsProposed` (9 per measured contract), `contractFieldsCorrected`, and `contractsNotMeasured` (confirmed before measurement existed). A confirmed contract field counts as corrected when its confirmed value differs from the proposed one, including a field proposed empty and filled by the person. Only counts SHALL be stored and returned, never field values. The block is null for a month that ended before both sources started; inside it, the three order fields are null for a month that ended before PDF order imports started.

#### Scenario: PDF order with corrections (T06)

- **WHEN** a PDF order with 3 extracted lines (one product replaced, one quantity changed, one kept) leaves draft in December
- **THEN** December has `orderDrafts` 1, `orderFieldsExtracted` 6 and `orderFieldsCorrected` 3

#### Scenario: PDF order still in draft (T06)

- **WHEN** a PDF order has not left draft
- **THEN** it is not counted in any month

#### Scenario: Contract confirmed with changes (T07)

- **WHEN** a manager confirms a proposal after changing one field and filling one field proposed empty
- **THEN** that proposal records 2 corrected fields at confirmation, and its month reports `contractsMeasured` 1, `contractFieldsProposed` 9 and `contractFieldsCorrected` 2

#### Scenario: Repeated confirmation (T07)

- **WHEN** the same proposal is confirmed again
- **THEN** the recorded count does not change

#### Scenario: Proposal confirmed before measurement (T07)

- **WHEN** a proposal was confirmed before corrections were recorded
- **THEN** its month counts it in `contractsNotMeasured`, not in `contractsMeasured`

#### Scenario: No values in the answer or the logs (T06)

- **WHEN** the metrics are read after corrections
- **THEN** the answer and the logs carry counts only, no product code, quantity, contract field value or customer code

### Requirement: Churn contacts and later purchases

For each month the system SHALL report `contactedCustomers` (distinct customers with a churn contact in the month), `returnedCustomers` (of those, customers with a billed title issued on a Recife date after the date of their first contact in that month and at most 90 days after it, up to today) and `stillObserving` (contacted customers without such a title whose 90 days have not ended). The answer SHALL describe the return as a purchase after the contact, never as caused by it.

#### Scenario: Purchases before, on and after the contact day (T08)

- **WHEN** customer A, contacted on 2026-12-03, has a title issued on 2026-12-01; customer B, contacted on 2026-12-03, has a title issued on 2026-12-03; customer C, contacted on 2026-12-03, has a title issued on 2026-12-04
- **THEN** A and B are not returned and C is returned

#### Scenario: Two contacts of one customer (T08)

- **WHEN** a customer is contacted twice in December
- **THEN** December's `contactedCustomers` counts the customer once

#### Scenario: Recent contact without a purchase (T08)

- **WHEN** a customer was contacted 10 days ago and has no later title
- **THEN** the customer counts in `stillObserving`

### Requirement: Measurement start and missing data

The answer SHALL report `measuredSince` for each source (orders, ERP order count, PDF order imports, contract corrections, churn contacts) as the Recife date of its first stored record, or null when it has none. A month that ends before a source's `measuredSince`, or any month when it is null, MUST carry that source's indicator block as null, not zeros. The answer SHALL also report `erpCountedThrough` (how far the ERP count reached) and `lastErpSyncAt` (the last successful synchronization round), each null when absent, and `generatedAt` and `timezone` `America/Recife`.

#### Scenario: Months before a source existed (T09)

- **WHEN** the first churn contact was stored on 2026-12-07 and the manager asks for `from=2026-10&to=2026-12`
- **THEN** `measuredSince.churnContacts` is `2026-12-07`, October and November have `churnContacts` null, and December has it filled

#### Scenario: No data at all (T09)

- **WHEN** no order, import, proposal correction or contact exists
- **THEN** every `measuredSince` entry is null and every indicator block of every month is null

### Requirement: Safe errors and published contract of the metrics

The answer SHALL be validated against its published schema before it is sent; a mismatch MUST answer a generic 500. A database failure MUST answer 500 without data. The answer and the logs MUST NOT carry customer codes or names, user ids or e-mails, order numbers or field values. The route SHALL be documented in the generated OpenAPI contract with its nullable blocks and reasons.

#### Scenario: Published contract (T13)

- **WHEN** the OpenAPI contract is generated
- **THEN** it documents `GET /api/v1/monitoring-metrics` for MANAGER, its query, its 200 body with nullable blocks and every reason, and the 400, 401, 403 and 500 answers

#### Scenario: Response outside the contract (T13)

- **WHEN** the assembled answer does not match the schema
- **THEN** the system answers a generic 500 without the body
