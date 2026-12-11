## MODIFIED Requirements

### Requirement: Live ERP credit and eligibility

An eligible submission SHALL use the current ERP customer and its titles issued on or after 2026-10-01, read with `tamanho=50` across all complete pages within the shared deadline. A submission SHALL read the customer and every title page reported by the ERP, each of which MAY retry at most once under the existing ERP policy for 429 and 503, all within one 15-second deadline. The system SHALL establish that the pages are complete and the records identify the requested customer: each page carries the requested number, every page reports the same `total` and `totalPaginas`, every page but the last holds exactly 50 titles, no title number repeats and the pages add up to `total`. The credit available in integer cents SHALL equal the live credit limit minus unpaid titles in coverage minus the orders in transit. An order in transit is another order of the same customer in SENDING, SENT, APPROVED or SEND_ERROR whose ERP order number is empty or is not the `pedidoErp` of any title read. Payment date identifies a paid title and unpaid titles due before today in Recife SHALL count as overdue. The decision SHALL be taken inside the database transaction, after the customer row is locked with `FOR NO KEY UPDATE` and the orders in transit are summed by a separate statement, so that two submissions of the same customer run one after the other.

#### Scenario: Use live data and count only covered unpaid titles

- **WHEN** the ERP returns an active customer with credit of 5,000,000 cents and 3,000,000 cents in unpaid, non-overdue titles, while local credit data disagrees
- **THEN** the submission decision uses 2,000,000 cents as the available credit
- **AND** an empty complete titles page leaves the full limit available
- **AND** a covered title due today in Recife is open, a covered unpaid title due yesterday is overdue, and paid or pre-window titles contribute neither balance nor delinquency

#### Scenario: Read up to three title pages

- **WHEN** the customer has 53 titles in coverage
- **THEN** the client reads page 1 with 50 titles and page 2 with 3 titles, both with `tamanho=50`, and decides with all 53
- **AND** the decision uses every valid title in these pages

#### Scenario: Read a fourth title page within the deadline

- **WHEN** the customer has 160 covered titles on four valid pages
- **THEN** the ERP is read for pages of 50, 50, 50 and 10 titles within 15 seconds, and the submission decision uses all 160

#### Scenario: Discount the orders already handed off

- **WHEN** two drafts of 1,500,000 cents for the same customer are submitted one after the other against 2,500,000 cents of live available credit
- **THEN** the first is accepted and the second returns the CREDIT_LIMIT 409 with 1,000,000 cents available
- **AND** when both are submitted at the same time, exactly one is accepted
- **AND** a SENT order whose ERP order number appears as `pedidoErp` of a title read is not counted twice, a SEND_ERROR order is counted, a CREDIT_BLOCKED order is not counted and an order of another customer does not change the result
- **AND** the discount also applies to a 409 that records nothing

#### Scenario: Customer missing in the ERP

- **WHEN** the ERP answers 404 for the customer of the draft
- **THEN** the API returns the blocked 409 with reasons `["CUSTOMER_NOT_FOUND"]` and `credit: null`, keeps DRAFT and calls no sender

#### Scenario: Refuse without reliable financial evidence

- **WHEN** a read is unavailable, exhausts its 15-second deadline (including a `Retry-After` that does not fit in it), returns invalid data, an inconsistent identity or title pages whose completeness cannot be established, including repeated title identifiers
- **THEN** the API returns a generic 503 and keeps the order in DRAFT with its items and history intact and no sender call
- **AND** it never uses local financial data as a fallback
- **AND** the client attempts only eligible retries within the budget, and responses and logs exclude the ERP key and payload
- **AND** the warning log names the order, the failed read (customer or titles and the page), the failure kind and the HTTP status
- **AND** an error that is not an ERP failure is not hidden as a 503: it returns the generic 500 and is logged
- **AND** a deadline failure returns a clear Portuguese message in the safe 503 response
