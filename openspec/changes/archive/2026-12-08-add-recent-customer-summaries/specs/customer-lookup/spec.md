## MODIFIED Requirements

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

## ADDED Requirements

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
