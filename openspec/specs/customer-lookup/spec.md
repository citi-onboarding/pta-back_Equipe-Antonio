# customer-lookup Specification

## Purpose

Let signed-in sellers, managers and finance staff find a customer and open its record with the credit figures and the answer to "can this customer get a new order", from the portal's stored copy of the ERP data and within the caller's allowed portfolio.

## Requirements

### Requirement: Customer search

A signed-in SELLER, MANAGER or FINANCE user SHALL be able to search customers with a `search` text and receive at most 20 customers ordered alphabetically by company name, ignoring accents and case, with ties broken by customer code. Each result SHALL contain only `code`, `companyName`, `cnpj`, `city`, `state`, `seller`, `status` and `hasOverdue`, with the original fields stored from the ERP (the CNPJ is not reformatted) and the boolean `hasOverdue` calculated according to Customer summary overdue disclosure. The search SHALL match when the text is contained in the company name or in the customer code, ignoring case and accents on both sides. The CNPJ SHALL be compared only when the trimmed text consists solely of digits, `.`, `/`, `-` and spaces with at least one digit; in that case the digits of the text SHALL be contained in the digits of the stored CNPJ, whatever punctuation either side has. Any other text SHALL never be compared with the CNPJ. The characters `%` and `_` SHALL be ordinary text, never wildcards.

#### Scenario: Seller finds a customer of the own portfolio by part of the name

- **GIVEN** the seller "Juliana Freitas" has the customer "Construtora Maracatu" and another seller has "Maracatu Norte Ltda"
- **WHEN** Juliana searches `maracatu`
- **THEN** the answer is 200 with exactly one customer, "Construtora Maracatu", containing only the keys `code`, `companyName`, `cnpj`, `city`, `state`, `seller`, `status` and `hasOverdue`

#### Scenario: Manager sees every seller's customers in alphabetical order

- **WHEN** a manager searches `maracatu`
- **THEN** both customers are listed, "Construtora Maracatu" before "Maracatu Norte Ltda"

#### Scenario: Case and accents are ignored, and CNPJ punctuation is ignored

- **GIVEN** customers "Elétrica São João" with CNPJ stored as `12.345.678/0001-90`, "Cabos Ltda" with CNPJ stored as `98765432000110`, "Eletrica Norte" and "Construção Ltda", and a customer with code `C0007`
- **WHEN** the user searches `eletrica sao`, `ELÉTRICA`, `c0007`, `12345678000190`, `12.345.678/0001-90`, `345.678` or `98.765.432/0001-10`
- **THEN** each search finds exactly the expected customer, and `ELÉTRICA` finds both "Elétrica São João" and "Eletrica Norte"
- **AND** `construcao` and `CONSTRUÇÃO` both find "Construção Ltda"

#### Scenario: Text that is not purely numeric never matches a CNPJ

- **WHEN** the user searches `Elétrica 345` or `C0007 12345678`
- **THEN** the answer is 200 with `customers` empty

#### Scenario: A customer code is not drowned by CNPJ matches

- **GIVEN** 25 customers whose CNPJs contain `0001` and whose names sort before "Zeta", and a customer with code `C0001` named "Zeta Comercial"
- **WHEN** the user searches `C0001`
- **THEN** the result contains "Zeta Comercial" and no customer matched only through its CNPJ

#### Scenario: A numeric text compares the CNPJ

- **WHEN** the user searches `0001` and more than 20 customers have a CNPJ containing `0001`
- **THEN** the answer lists exactly 20 of them

#### Scenario: Wildcard characters are plain text

- **GIVEN** customers whose names and codes contain none of `%%`, `__`, `m_racatu` or `--`
- **WHEN** the user searches `%%`, `__`, `m_racatu`, `--` or `' OR 1=1 --`
- **THEN** each answer is 200 with `customers` empty, never the whole customer base

#### Scenario: Short numeric text matches only what contains it

- **WHEN** the user searches `45`
- **THEN** only customers whose CNPJ digits, name or code contain `45` are listed

#### Scenario: Results are capped and ordered

- **GIVEN** 25 customers whose names contain the search text, one of them named "Álamo ..."
- **WHEN** the user searches that text
- **THEN** the answer lists exactly 20, ordered by company name ignoring accents and case with ties broken by code, and "Álamo ..." sorts together with the names that begin with `a`

### Requirement: Search input validation

The search SHALL require a `search` text of 2 to 100 characters after trimming surrounding spaces, given once. Any other input SHALL be answered with 400 as `application/problem+json`, and nothing SHALL be searched.

#### Scenario: Missing, empty or too short text

- **WHEN** the user calls the search without `search`, with an empty text, with the single character `a`, with the single character `a` surrounded by spaces, or with `%`
- **THEN** the answer is 400 `application/problem+json`

#### Scenario: Too long text

- **WHEN** the user searches a text of 101 characters
- **THEN** the answer is 400 `application/problem+json`

#### Scenario: Text sent twice

- **WHEN** the user calls `?search=ab&search=cd`
- **THEN** the answer is 400 `application/problem+json`

#### Scenario: Limits that are accepted

- **WHEN** the user searches a text of exactly 2 characters, of exactly 100 characters, or the text `ab` surrounded by spaces (2 characters after trimming)
- **THEN** each answer is 200

### Requirement: Customer record and credit figures

A signed-in SELLER, MANAGER or FINANCE user SHALL be able to open one customer by its code and receive `code`, `companyName`, `cnpj`, `city`, `state`, `segment`, `seller`, `status`, `creditLimitCents`, `openCents`, `overdueCents`, `availableCents`, `overdueReceivables`, `newOrder` and `asOf`, with money as integer cents (RN-13). A receivable with a paid date SHALL count in neither `openCents` nor `overdueCents`, whatever status the ERP stored for it. Among unpaid receivables, one due before `asOf` SHALL count in `overdueCents` and one due on or after `asOf` SHALL count in `openCents`. `availableCents` SHALL equal `creditLimitCents` minus `openCents` minus `overdueCents` (RN-01) and MAY be negative. Receivables of other customers SHALL NOT count. `asOf` SHALL be today's date in Recife as `YYYY-MM-DD`. The code SHALL be matched exactly and SHALL have 1 to 64 characters.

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

### Requirement: Overdue receivables

The record SHALL list every overdue receivable of the customer, each with `number` (the ERP receivable number, an integer), `amountCents`, `dueOn` (`YYYY-MM-DD`) and `daysOverdue`, ordered by due date ascending and then by number. `dueOn` SHALL be the stored calendar day, with no shift by time zone. `daysOverdue` SHALL be the whole number of calendar days from `dueOn` to `asOf`, at least 1. A receivable due today SHALL be open, not overdue. The overdue list SHALL have no limit on its size, and `overdueCents` SHALL be the sum of its amounts.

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

The record SHALL contain `newOrder` with `allowed` and `reasons`. `reasons` SHALL list every reason that applies, in this order: `OVERDUE_RECEIVABLES` when the customer has at least one overdue receivable, `CUSTOMER_BLOCKED` when its status is Bloqueado and `CUSTOMER_INACTIVE` when its status is Inativo. `allowed` SHALL be true exactly when `reasons` is empty. The available credit SHALL NOT influence `allowed`, and an overdue receivable SHALL NOT change the `status` shown.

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

A SELLER SHALL find and open only customers whose seller code equals the seller code of that user, compared exactly (same case, no trimming). The seller code SHALL be read for every request, so a change in the user or in the customer applies to the next request. For a SELLER, a search SHALL omit customers outside the portfolio, and the record of an existing customer outside the portfolio SHALL be answered with 403 `application/problem+json` that contains no customer data. A SELLER without a seller code SHALL receive an empty search result and 403 on every record, including a code that does not exist. MANAGER and FINANCE users SHALL see customers of every seller.

#### Scenario: Seller cannot find another seller's customer

- **GIVEN** a customer of another seller
- **WHEN** Juliana searches its company name, its CNPJ with and without punctuation, or its code
- **THEN** each answer is 200 with `customers` empty

#### Scenario: Seller cannot open another seller's customer

- **WHEN** Juliana opens the record of that customer
- **THEN** the answer is 403 `application/problem+json` whose body contains no company name, CNPJ, limit or receivable data

#### Scenario: Seller without a seller code

- **GIVEN** a SELLER whose seller code is empty
- **WHEN** the seller searches any text, opens an existing customer or opens a code that does not exist
- **THEN** the search answers 200 with `customers` empty and both record requests answer 403

#### Scenario: Seller code must match exactly

- **GIVEN** a seller whose code differs from the customers' seller code only in case or by a trailing space
- **WHEN** the seller searches or opens one of those customers
- **THEN** nothing is found and the record answers 403

#### Scenario: Portfolio changes apply to the next request

- **GIVEN** a seller who opened a customer's record and found it in a search
- **WHEN** the synchronization moves the customer to another seller
- **THEN** the next record request answers 403 and the next search no longer lists the customer
- **AND** when the seller's own seller code is changed, the next requests use the new value without a restart

#### Scenario: Missing code for a seller with a portfolio

- **WHEN** a seller with a seller code opens a code that does not exist
- **THEN** the answer is 404

#### Scenario: Manager and finance see every seller

- **WHEN** a manager or a finance user searches or opens customers of different sellers
- **THEN** every customer is found and opened

### Requirement: Access by role

Both routes SHALL require a valid session. Without a session, with an invalid token or with an expired session the answer SHALL be 401 `application/problem+json`. A user with the ADMIN role SHALL receive 403 on both routes.

#### Scenario: Anonymous, invalid or expired session

- **WHEN** a caller without a token, with an invalid token or with an expired session calls the search or the record
- **THEN** each answer is 401 `application/problem+json`

#### Scenario: Administrator

- **WHEN** an ADMIN user calls the search or the record
- **THEN** each answer is 403 `application/problem+json`

#### Scenario: Manager and finance

- **WHEN** a MANAGER or FINANCE user calls the search or the record
- **THEN** each answer is 200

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

### Requirement: Response contract and speed

Every successful answer SHALL contain exactly the documented keys and no other field, even if an internal layer produces more. An answer, or the session data read after the role guard, that does not satisfy its schema SHALL be treated as a server failure (500), never as a client validation error (400). A search and a record read SHALL each answer within 2000 milliseconds with about 150 customers and 600 receivables stored (US-004).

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

- **GIVEN** 150 customers and 600 receivables
- **WHEN** one search and one record read are timed
- **THEN** each answers 200 in under 2000 milliseconds

### Requirement: Recent customer list

`GET /api/v1/customers/recent` SHALL require a valid session and allow SELLER, MANAGER and FINANCE. An unauthorized role SHALL receive 403 and a missing, invalid or expired session SHALL receive 401, both as `application/problem+json`. The successful response SHALL be 200 with exactly `{ customers: [...] }` and at most five customer summaries with the same fields as Customer search.

A SELLER SHALL see only customers whose current seller code matches the user's code exactly, with case and whitespace preserved. The user's current seller code and customer ownership SHALL apply on every request. A SELLER without a seller code SHALL receive an empty list. MANAGER and FINANCE SHALL be eligible to see customers across all portfolios. The route SHALL take no parameters and ignore query strings.

A customer SHALL qualify only with a non-draft portal order or an issued billing title. The latest activity day SHALL be the maximum of the Recife date of order creation and the stored day of title issuance. Billing titles SHALL follow RN-17 (spreadsheet before 2026-10-01, ERP from 2026-10-01 onward). Historical spreadsheet orders SHALL NOT count. The list SHALL sort by latest day descending, then customer code ascending.

#### Scenario: Recent activity across sources is capped at five customers

- **GIVEN** seven customers in one seller's portfolio with distinct latest activity days, including ERP titles and sent orders newer than the respective customers' titles
- **WHEN** the seller requests recent customers
- **THEN** the response is 200 with exactly five customers in latest-day order, with only `code`, `companyName`, `cnpj`, `city`, `state`, `seller`, `status` and `hasOverdue`
- **AND** a second seller with two eligible customers, one with only a pre-cutover spreadsheet title, receives both

#### Scenario: Role and session determine access

- **GIVEN** eligible customers in two portfolios
- **WHEN** MANAGER and FINANCE request recent customers
- **THEN** each sees eligible customers across both portfolios ranked by activity
- **AND** an ADMIN receives 403 and a caller with no valid session receives 401, both as `application/problem+json`

#### Scenario: The former seller can find a transferred customer only through search

- **GIVEN** a transferred customer with an older title from the former seller's tenure and an order and title after the transfer
- **WHEN** the former and current sellers request their recent customers
- **THEN** the customer appears only in the current seller's list, even when the former seller has space for another customer
- **AND** the former seller can still find the customer by name through search under S2-21

#### Scenario: Portfolio isolation is exact and takes effect on the next request

- **GIVEN** two sellers with activity in each portfolio, sellers whose codes differ from those portfolios only in case or trailing space, and a SELLER without a seller code
- **WHEN** they request the recent list, including a request passing another portfolio through `?seller=`
- **THEN** the first two see only their own portfolios and the other callers receive 200 with an empty list
- **AND** after a transfer each former and current portfolio reflects the updated ownership on the next request

#### Scenario: Every non-draft order status qualifies as activity

- **GIVEN** customers with no activity, with only a spreadsheet order, with only a draft, and with a single order for each non-draft status
- **WHEN** each eligible customer is checked through the recent list
- **THEN** each non-draft status contributes activity and the other customers are absent
- **AND** a portfolio without qualifying activity receives 200 with an empty list

#### Scenario: Recife day controls ranking and customer code breaks ties

- **GIVEN** a title issued on 2026-11-19 for customer A and an order created at 02:00 UTC on 2026-11-20 for customer B, whose code sorts after A
- **WHEN** recent customers are requested
- **THEN** A precedes B
- **AND** an order for B at 03:00 UTC on 2026-11-20 puts B first
- **AND** a spreadsheet title issued on or after 2026-10-01 does not contribute activity

### Requirement: Customer summary overdue disclosure

Customer search and the recent list SHALL return a required boolean `hasOverdue`. It SHALL be true when credit information may be disclosed to the caller and at least one receivable from the local ERP copy has no paid date and is due strictly before today in Recife. The stored status and spreadsheet titles SHALL NOT contribute to the flag. For a former seller who still finds a transferred customer through search, the flag SHALL be false to withhold the customer's credit situation.

#### Scenario: The summary flag agrees with the authorized customer record

- **GIVEN** five customers with, respectively, an unpaid title due yesterday, an unpaid title due today, a paid title with ERP status `VENCIDO`, an unpaid title due yesterday with ERP status `PAGO`, and only an unpaid overdue spreadsheet title
- **WHEN** a caller with full access to their credit information searches for them, requests the recent list and opens their records
- **THEN** both lists report true, false, false, true and false for the respective customers
- **AND** each flag equals whether its record lists any overdue receivables

#### Scenario: False withholds overdue information from the former seller

- **GIVEN** a transferred customer with unpaid overdue ERP titles issued before and after the transfer
- **WHEN** the former seller, current seller, MANAGER and FINANCE search for the customer
- **THEN** the former seller receives false and each other caller receives true

#### Scenario: An unpaid title becomes overdue at midnight in Recife

- **GIVEN** an unpaid title due 2026-11-29
- **WHEN** the caller searches and requests the recent list at 02:59:59 UTC on 2026-11-30
- **THEN** both return false for the customer
- **AND** both return true at 03:00:00 UTC

#### Scenario: Search flags preserve the existing selection and ordering

- **GIVEN** 25 matching customers, some with an overdue receivable
- **WHEN** the caller runs a matching search
- **THEN** exactly the first 20 in the existing search order are returned, each with its own flag
- **AND** a search with no matches returns an empty list

### Requirement: Customer list safety and performance

Both lists SHALL use stored portal data without calling the ERP (RN-14, RN-15). A storage failure SHALL yield 500 `application/problem+json` with generic detail and without a stack trace or customer data. Logs SHALL omit customer data even when a storage error includes it. Search and recent customers SHALL each answer in under 2000 milliseconds with 150 customers, 600 ERP receivables and 50 transfers (US-004). The generated API contract SHALL document recent customer session security and the 200, 401, 403 and 500 responses. It SHALL require `hasOverdue` for customer summaries and SHALL preserve the existing customer record schema.

#### Scenario: Redacted storage failures and no ERP traffic

- **GIVEN** an outgoing ERP call would fail the test
- **WHEN** recent customers and search results are requested
- **THEN** both can answer from stored data without a network call to the ERP
- **AND** when the recent read or the overdue lookup for a search fails with a message containing a company name and CNPJ, the affected request returns a generic 500 and neither value appears in the response or logs

#### Scenario: Customer lists answer within the time budget

- **GIVEN** 150 customers, 600 ERP titles and 50 transfers
- **WHEN** search and recent customers are timed with a seller session and recent customers is timed with a manager session
- **THEN** each answers 200 in under 2000 milliseconds and each recent list returns five customers

#### Scenario: The generated contract documents the secured list and required flag

- **WHEN** the generated OpenAPI document is inspected
- **THEN** the recent operation documents session security and 200, 401, 403 and 500
- **AND** the customer summary requires the boolean `hasOverdue` and the customer record schemas retain their existing shape
