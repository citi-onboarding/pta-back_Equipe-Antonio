## ADDED Requirements

### Requirement: Monthly ERP order count

After the customers, products and receivables of a round are copied and the round outcome is decided, and within the same round and lease but with its own deadline 5 seconds before the round deadline, the system SHALL count the ERP orders created since counting started, per Recife month of their creation time, reading the ERP order listing forward with pages of 50 and at most 5 page reads per round. The first round with counting sets its starting point at the end of the listing and counts nothing (no backfill). Each page read SHALL be saved in one transaction with the counts and the position reached, so an interrupted round never counts an order twice and never skips one. The saved position SHALL be the page that holds the last counted order, and the step MUST read a following page only when the listing reports it. The step MUST be skipped when its deadline is near or the round met a rate limit, and MUST NOT change the outcome or the results of the customers, products and receivables: a failure other than losing the lease only skips the step. Logs SHALL carry only the codes `ERP_ORDER_COUNT_ADVANCED` (pages saved, rows counted) and `ERP_ORDER_COUNT_SKIPPED` (a reason code: `rate_limited`, `deadline_near`, `erp_error`, `storage_error` or `erp_order_listing_unordered`), never order data.

#### Scenario: First counting round sets the starting point (T11)

- **WHEN** a round completes and counting never ran
- **THEN** the system reads the first and the last listing page, records the last order number and page as its starting point and the current time as the start of counting, and counts no order

#### Scenario: New orders on the last page (T11)

- **WHEN** the next round finds 3 new orders on the last page, two created in December and one without a valid creation time
- **THEN** December's count grows by 2 and December is marked with the reason `erp_order_date_missing`

#### Scenario: Interrupted round resumes without duplicates (T11)

- **WHEN** 120 new orders span 3 pages and the round stops after saving the first page
- **THEN** the next round continues from the saved position and each of the 120 orders is counted exactly once

#### Scenario: Unordered listing stops the count (T11)

- **WHEN** a page lists order numbers that do not increase, or creation times that go back, inside the page or from the last row of the page before
- **THEN** the step saves nothing from that page, every month not yet complete is marked with `erp_order_listing_unordered`, and later rounds stop on the same page until an operator resets the counting state

#### Scenario: Orders with a portal reference (T11)

- **WHEN** counted orders carry a portal reference
- **THEN** they also add to the month's count of orders with a portal reference

#### Scenario: Last page of exactly fifty orders (T11)

- **WHEN** the last page read had 50 orders
- **THEN** the position stays on that page, the next round reads that page again, and goes on to the following page only if the listing reports it, treating an empty page as the end

#### Scenario: Completeness follows the counted position (T11)

- **WHEN** counting started on 2026-11-15 and the count reached 2026-12-31T23:00 Recife time
- **THEN** October has no count, November stays partial for ever, December is partial, and December becomes complete only after an order created on 2027-01-01 Recife time is counted

#### Scenario: Step skipped near the deadline or after a rate limit (T12)

- **WHEN** the round deadline is near or the round waited for a rate limit
- **THEN** the step reads nothing, logs `ERP_ORDER_COUNT_SKIPPED` with its reason code, keeps the saved position, and the round outcome and the results for customers, products and receivables are unchanged

#### Scenario: At most five pages per round (T12)

- **WHEN** more than 5 pages of new orders exist
- **THEN** the round reads at most 5 listing pages and the next round continues from the saved position

#### Scenario: A count that fails or runs long never changes the round (T12)

- **WHEN** a count read spends the time left or the database fails during the step
- **THEN** the step logs `ERP_ORDER_COUNT_SKIPPED` with its reason code and no message, and the round still ends `completed`; only losing the lease fails the round

#### Scenario: Production rounds run the count (T11)

- **WHEN** the application composes the synchronization round
- **THEN** that round counts the ERP orders, not only a service assembled by hand in a test
