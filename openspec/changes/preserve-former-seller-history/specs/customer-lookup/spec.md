## MODIFIED Requirements

### Requirement: Customer record and credit figures

A signed-in SELLER, MANAGER or FINANCE user SHALL be able to open one customer by its code and receive `access`, `titles`, `code`, `companyName`, `cnpj`, `city`, `state`, `segment`, `seller`, `status`, `creditLimitCents`, `openCents`, `overdueCents`, `availableCents`, `overdueReceivables`, `newOrder` and `asOf`, with money as integer cents (RN-13). For `FULL` access, a receivable with a paid date SHALL count in neither `openCents` nor `overdueCents`, whatever status the ERP stored for it. Among unpaid receivables, one due before `asOf` SHALL count in `overdueCents` and one due on or after `asOf` SHALL count in `openCents`. `availableCents` SHALL equal `creditLimitCents` minus `openCents` minus `overdueCents` (RN-01) and MAY be negative. Receivables of other customers SHALL NOT count. `asOf` SHALL be today's date in Recife as `YYYY-MM-DD`. The code SHALL be matched exactly and SHALL have 1 to 64 characters.

#### Scenario: Seller opens the record of a customer with an overdue receivable

- **GIVEN** the customer "Construtora Maracatu", active, with a credit limit of 5000000, unpaid receivables of 1200000 and 600000 due in the future, and one of 600000 due 12 days before today
- **WHEN** its seller opens the record
- **THEN** the answer is 200 with `creditLimitCents` 5000000, `openCents` 1800000, `overdueCents` 600000 and `availableCents` 2600000
- **AND** `segment`, `city`, `state` and `seller` are the stored values and `asOf` is today in Recife

#### Scenario: Paid date wins over a stale ERP status

- **GIVEN** a receivable whose ERP status says overdue but which has a paid date, an unpaid receivable due last month whose ERP status says open, and an unpaid receivable due in the future whose ERP status says paid
- **WHEN** the record is opened
- **THEN** the first counts in neither `openCents` nor `overdueCents`, the second counts as overdue and the third counts as open

#### Scenario: Customer without receivables

- **GIVEN** a customer with no unpaid receivable, and another customer whose receivables belong to a different customer code
- **WHEN** the first customer's record is opened
- **THEN** `openCents` and `overdueCents` are 0, `availableCents` equals the credit limit, `overdueReceivables` is empty and the other customer's receivables are not counted

#### Scenario: Available credit can be negative

- **GIVEN** an active customer with a credit limit of 100, unpaid open receivables of 150 and no overdue receivable
- **WHEN** the record is opened
- **THEN** `availableCents` is -50

#### Scenario: Zero limit without receivables

- **GIVEN** a customer with a credit limit of 0 and no receivable
- **WHEN** the record is opened
- **THEN** `availableCents` is 0

#### Scenario: Code that is too long

- **WHEN** the user opens a customer with a code of 65 characters
- **THEN** the answer is 400 `application/problem+json`

#### Scenario: Code that does not exist

- **WHEN** a manager opens a code that matches no customer
- **THEN** the answer is 404 `application/problem+json`

#### Scenario: Code matching is exact

- **WHEN** a manager opens the lower-cased form of an existing customer's code
- **THEN** the answer is 404 and the customer is not returned

#### Scenario: Current seller, manager and finance see the complete record (T07)

- **WHEN** the current seller, a manager or a finance user opens a transferred customer's record
- **THEN** each receives `access: FULL`, all of that customer's ERP titles and the credit figures computed by the rules above

#### Scenario: An untransferred customer is still in the current portfolio (T10)

- **WHEN** a seller searches for and opens a customer assigned to that seller without a recorded transfer
- **THEN** the customer is listed and its record has `access: FULL`, all its ERP titles and the credit figures

### Requirement: Overdue receivables

A record with `access: FULL` SHALL list every overdue receivable of the customer, each with `number` (the ERP receivable number, an integer), `amountCents`, `dueOn` (`YYYY-MM-DD`) and `daysOverdue`, ordered by due date ascending and then by number. `dueOn` SHALL be the stored calendar day, with no shift by time zone. `daysOverdue` SHALL be the whole number of calendar days from `dueOn` to `asOf`, at least 1. A receivable due today SHALL be open, not overdue. The overdue list SHALL have no limit on its size, and `overdueCents` SHALL be the sum of its amounts.

#### Scenario: Overdue receivable shows amount, date and days

- **GIVEN** an unpaid receivable of 600000 whose due date is 12 days before today
- **WHEN** the record is opened
- **THEN** `overdueReceivables` contains one item with the receivable's integer number, `amountCents` 600000, `dueOn` exactly the stored date and `daysOverdue` 12

#### Scenario: Several overdue receivables

- **GIVEN** three overdue receivables with different due dates
- **WHEN** the record is opened
- **THEN** the list is ordered by `dueOn` ascending, and `overdueCents` is the sum of their amounts

#### Scenario: Receivable due today or yesterday

- **GIVEN** one unpaid receivable due today and one due yesterday
- **WHEN** the record is opened
- **THEN** the first is counted as open and absent from `overdueReceivables`, and the second is overdue with `daysOverdue` 1

#### Scenario: Today is the day in Recife

- **WHEN** the record is opened at 02:59:59 UTC on 2026-11-30
- **THEN** `asOf` is `2026-11-29`
- **AND** when it is opened at 03:00:00 UTC on 2026-11-30, `asOf` is `2026-11-30`

#### Scenario: The due date is the stored calendar day

- **GIVEN** a receivable stored with the due date 2026-11-17
- **WHEN** the record is opened by a server running in the America/Recife zone or in UTC
- **THEN** `dueOn` is `2026-11-17` in both cases

### Requirement: New order eligibility

A record with `access: FULL` SHALL contain `newOrder` with `allowed` and `reasons`. `reasons` SHALL list every reason that applies, in this order: `OVERDUE_RECEIVABLES` when the customer has at least one overdue receivable, `CUSTOMER_BLOCKED` when its status is Bloqueado and `CUSTOMER_INACTIVE` when its status is Inativo. `allowed` SHALL be true exactly when `reasons` is empty. The available credit SHALL NOT influence `allowed`, and an overdue receivable SHALL NOT change the `status` shown.

#### Scenario: Overdue receivable blocks even with credit left

- **GIVEN** an active customer with an overdue receivable and a large positive available credit
- **WHEN** the record is opened
- **THEN** `newOrder` is `{ allowed: false, reasons: ["OVERDUE_RECEIVABLES"] }` and `status` is still the stored status

#### Scenario: Active customer without overdue receivable

- **GIVEN** an active customer with no receivable
- **WHEN** the record is opened
- **THEN** `newOrder` is `{ allowed: true, reasons: [] }`

#### Scenario: Blocked customer

- **GIVEN** a blocked customer with no receivable
- **WHEN** the record is opened
- **THEN** `newOrder` is `{ allowed: false, reasons: ["CUSTOMER_BLOCKED"] }`

#### Scenario: Inactive customer

- **GIVEN** an inactive customer with no receivable
- **WHEN** the record is opened
- **THEN** `newOrder` is `{ allowed: false, reasons: ["CUSTOMER_INACTIVE"] }`

#### Scenario: Every reason is listed

- **GIVEN** a blocked customer with an overdue receivable, and an inactive customer with an overdue receivable
- **WHEN** their records are opened
- **THEN** the first has `reasons` `["OVERDUE_RECEIVABLES", "CUSTOMER_BLOCKED"]` and the second `["OVERDUE_RECEIVABLES", "CUSTOMER_INACTIVE"]`, both with `allowed` false

#### Scenario: Negative available credit alone does not block

- **GIVEN** an active customer with negative available credit and no overdue receivable
- **WHEN** the record is opened
- **THEN** `newOrder.allowed` is true

### Requirement: Seller portfolio

A SELLER SHALL find and open only customers currently assigned to that user's seller code or with a recorded transfer from that code. Both comparisons SHALL be exact (same case, no trimming). The seller code SHALL be read for every request, so a change in the user, the customer or the transfer history applies to the next request. For a SELLER, a search SHALL omit customers outside the portfolio, and the record of an existing customer outside the portfolio SHALL be answered exactly like a code that does not exist: 404 `application/problem+json` with the same `type`, `title` and `detail`, so the codes that exist cannot be discovered (RN-08, ADR-0036). A SELLER without a seller code SHALL receive an empty search result and 403 on every record, including a code that does not exist. MANAGER and FINANCE users SHALL see customers of every seller.

#### Scenario: Seller cannot find another seller's customer

- **GIVEN** a customer Juliana has never served
- **WHEN** Juliana searches its company name, its CNPJ with and without punctuation, or its code
- **THEN** each answer is 200 with `customers` empty

#### Scenario: Seller cannot open another seller's customer

- **WHEN** Juliana opens the record of that customer
- **THEN** the answer is 404 `application/problem+json` with the same `type`, `title` and `detail` as for a code that does not exist, and no company name, CNPJ, limit or receivable data

#### Scenario: Seller without a seller code

- **GIVEN** a SELLER whose seller code is empty
- **WHEN** the seller searches any text, opens an existing customer or opens a code that does not exist
- **THEN** the search answers 200 with `customers` empty and both record requests answer 403

#### Scenario: Seller code must match exactly

- **GIVEN** a seller whose code differs from the current seller code or the recorded former seller code only in case or by a trailing space
- **WHEN** the seller searches or opens one of those customers
- **THEN** nothing is found and the record answers 404

#### Scenario: Portfolio changes apply to the next request

- **GIVEN** a seller who opened a customer's record and found it in a search
- **WHEN** the synchronization moves the customer to another seller
- **THEN** the next search still lists the customer and the next record has `access: FORMER_SELLER` and only the seller's own titles
- **AND** when the seller's own seller code is changed, the next requests use the new value without a restart

#### Scenario: Missing code for a seller with a portfolio

- **WHEN** a seller with a seller code opens a code that does not exist
- **THEN** the answer is 404

#### Scenario: Manager and finance see every seller

- **WHEN** a manager or a finance user searches or opens customers of different sellers
- **THEN** every customer is found and opened

#### Scenario: Reverse transfers preserve each seller's own access (T06)

- **GIVEN** one customer transferred from Juliana to Patrícia and another transferred from Patrícia to Juliana
- **WHEN** both sellers open both records
- **THEN** each has full access to the customer she holds and sees only the titles from her own period for the customer she lost

#### Scenario: Transfer history takes effect on the next request (T11)

- **GIVEN** a customer now held by Patrícia with no transfer yet recorded, and Juliana receives an empty search and 404 for its record
- **WHEN** a transfer from Juliana to Patrícia is recorded and Juliana repeats the requests in the same session
- **THEN** the search lists the customer and the record grants former-seller access

### Requirement: Stored data only and no personal data in logs or errors

Both routes SHALL answer from the portal's stored data and SHALL NOT call the ERP (RN-14, RN-15). The system SHALL NOT write the search text, a CNPJ or a company name to its logs, on success or on failure. A failure SHALL be answered with 500 `application/problem+json` with a generic detail and without a stack trace or customer data.

#### Scenario: No ERP call

- **WHEN** a search and a record are requested while any outgoing network call would fail the test
- **THEN** both answer from stored data and no outgoing call was made

#### Scenario: Successful requests leave no personal data in the log

- **WHEN** a search by company name, a search by CNPJ and a record read succeed
- **THEN** no log line contains the search text, a CNPJ or a company name

#### Scenario: Storage failure

- **GIVEN** the database fails with an error whose message contains the search text and a CNPJ
- **WHEN** a search or a record is requested
- **THEN** the answer is 500 `application/problem+json` with a generic detail, without stack trace or customer data
- **AND** no log line contains the search text, the CNPJ or the company name

#### Scenario: Failed title or transfer-history read (T08)

- **WHEN** a title or transfer-history read fails and the storage error contains a company name, CNPJ or search text
- **THEN** the answer is a generic 500 Problem Details response and neither the response nor the logs contain those values

### Requirement: Response contract and speed

Every successful answer SHALL contain exactly the documented keys and no other field, even if an internal layer produces more. An answer, or the session data read after the role guard, that does not satisfy its schema SHALL be treated as a server failure (500), never as a client validation error (400). A search and a record read SHALL each answer within 2000 milliseconds with about 150 customers, 600 receivables and recorded transfers for a third of the customers stored, with recorded transfers for a third of the customers (US-004).

#### Scenario: Internal fields do not leak

- **WHEN** a successful answer is produced from data that carries extra internal fields, such as the seller's e-mail
- **THEN** the body contains only the documented keys

#### Scenario: An answer that breaks its schema is a server failure

- **WHEN** an internal layer produces a search result or a record that does not satisfy the documented schema, such as a status outside the enum or a fractional amount in cents
- **THEN** the answer is 500 `application/problem+json` with the generic detail, without the schema's field names, the offending values or any customer data
- **AND** the failure is logged once, with a fixed message that carries no part of the produced data

#### Scenario: A session that breaks the module's contract is a server failure

- **GIVEN** the role guard accepted the caller
- **WHEN** the session data read by the customers routes does not satisfy the module's session schema, such as a session without a user id
- **THEN** the answer is 500 `application/problem+json` with the generic detail, the service is not called and the failure is logged once with a fixed message that carries no session data

#### Scenario: Answer time

- **GIVEN** 150 customers, 600 receivables and recorded transfers for a third of the customers
- **WHEN** one seller search and one former-seller record read are timed
- **THEN** each answers 200 in under 2000 milliseconds

#### Scenario: Published customer record contract (T15)

- **WHEN** a client reads the published OpenAPI document and opens a record
- **THEN** the successful response has exactly the documented keys, including `access`, `titles` and the six credit fields, with the title row fields described by the schema and one record schema per access mode, discriminated by `access`: integer credit fields for `FULL` and null credit fields for `FORMER_SELLER`

## ADDED Requirements

### Requirement: Customer record titles and historical access

The customer's current seller, MANAGER and FINANCE SHALL receive `access: FULL` and all of the customer's ERP titles. A seller with a recorded transfer from their own seller code who no longer holds the customer SHALL receive `access: FORMER_SELLER` and only ERP titles attributed to that code under the seller-at-issue rule in the sales dashboard. The `seller` field SHALL identify the current seller in both cases. Each title SHALL contain only integer `number`, integer `amountCents`, `issuedOn`, `dueOn` and `paidOn`, with dates in `YYYY-MM-DD` and `paidOn` null when unpaid. Titles SHALL be ordered by `issuedOn` descending and `number` descending. Exactly for `FORMER_SELLER` the fields `creditLimitCents`, `openCents`, `overdueCents`, `availableCents`, `overdueReceivables` and `newOrder` SHALL all be null.

#### Scenario: Former seller finds Surubim and sees the served period (T01, T02)

- **GIVEN** Surubim transferred from Juliana to Patrícia on 2026-11-20 in Recife and has titles in October and on 2026-11-01, 2026-11-19, 2026-11-20 and 2026-11-21
- **WHEN** Juliana searches for Surubim and opens its record
- **THEN** the search lists Surubim and the record has `access: FORMER_SELLER`, identifies Patrícia as the current seller and shows only the October, November 1 and November 19 titles with their exact amounts and dates, in descending issue date and number order
- **AND** the six credit fields are all null

#### Scenario: Multiple assignments expose only the periods served (T05)

- **WHEN** A and B open records for customers transferred A to B to A and A to B to C, and C opens the second customer's record
- **THEN** each current seller receives full access and each former seller receives titles attributed to that seller's own periods
- **AND** a former seller who has no title in the served periods can open the record with an empty `titles` list

#### Scenario: Historical lookup access does not allow order creation (T13)

- **WHEN** a former seller tries to create an order for a customer now assigned to another seller
- **THEN** the request is refused with the same status as for a customer the seller never held

#### Scenario: A transfer commits while a customer record is being read

- **WHEN** a transfer commits after the request has resolved the customer's portfolio and before it reads the titles or credit
- **THEN** the access mode, title visibility and credit fields reflect the same stored snapshot
- **AND** the next request sees the committed transfer
