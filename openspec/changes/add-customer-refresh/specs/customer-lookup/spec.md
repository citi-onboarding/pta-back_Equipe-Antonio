## ADDED Requirements

### Requirement: Customer refresh on demand

A signed-in SELLER, MANAGER or FINANCE user SHALL be able to refresh one customer with `POST /api/v1/customers/{code}/refresh`, without a body (US-003). The system SHALL read that customer and its receivables from the ERP, store them with the same rules as the synchronization (including the seller history) and answer 200 with the record, as the record read would give it to that caller, plus `refreshedAt`, the time of the refresh. All ERP reads SHALL finish before anything is stored. A failed write SHALL leave the previous stored customer record, seller history, receivables and freshness intact. A successful refresh SHALL remove stored ERP titles for that customer that are absent from the complete ERP snapshot within its date coverage. The refresh SHALL NOT change synchronization checkpoints, run records or status.

#### Scenario: A paid title raises the available credit (T01)

- **GIVEN** a customer with a limit of 5000000 and stored unpaid titles of 1000000 and 600000, and the ERP showing the second one paid
- **WHEN** its seller refreshes the customer
- **THEN** the answer is 200 with `availableCents` 4000000, that title with its `paidOn`, and `refreshedAt` and `dataAsOf` equal to the request time
- **AND** the ERP received exactly one customer read and one receivables read of 50 per page, both authenticated with the team key

#### Scenario: A complete snapshot omits a stored title

- **GIVEN** a previously refreshed customer with two ERP titles in the covered period
- **WHEN** a complete refresh returns only the second title
- **THEN** the record keeps that title and removes the omitted one
- **AND** an empty complete snapshot removes all covered titles for that customer, leaving other customers and earlier data intact

#### Scenario: Manager and finance refresh any customer (T02)

- **WHEN** a manager or a finance user refreshes a customer of any seller
- **THEN** the answer is 200

#### Scenario: A new overdue title lowers the available credit (T12)

- **GIVEN** the ERP lists a new unpaid title due yesterday in Recife
- **WHEN** the customer is refreshed
- **THEN** `availableCents` drops by its amount, the title is in `overdueReceivables`, and the stored dates and cents are the ERP's

#### Scenario: The ERP moved the customer to another seller (T10)

- **WHEN** a seller refreshes a customer the ERP now gives to another seller
- **THEN** one seller change is recorded, the answer is 200 with `access: FORMER_SELLER` and null credit fields, and the seller's next refresh answers 404

### Requirement: Refresh access and input

A SELLER SHALL refresh only customers currently in their portfolio. Any other code, including another portfolio, a customer they used to serve, a SELLER without a seller code and an unknown code, SHALL be answered with 404 (RN-08). A code that matches no customer SHALL be answered with 404 for every role, and a code longer than 64 characters with 400. A refused request SHALL make no ERP read, change no customer and consume no refresh slot.

#### Scenario: Seller outside the portfolio (T03)

- **WHEN** a seller refreshes another seller's customer, a former customer, an unknown code, or any code while having no seller code
- **THEN** the answer is 404, the ERP receives nothing, no refresh attempt is kept and the customer is unchanged

#### Scenario: Role or session refused (T03)

- **WHEN** an ADMIN or a caller without a session asks for a refresh
- **THEN** the answer is 403 or 401 respectively, with no ERP read

#### Scenario: Code limits (T04)

- **WHEN** a code of 65 characters or an unknown code of 64 characters is refreshed
- **THEN** the answers are 400 and 404 respectively

### Requirement: Refresh usage limit

A customer SHALL be refreshed at most once every 120 seconds, across all users and all instances of the service (RN-15). A request inside that window SHALL be answered with 429 of type `https://node-boilerplate.dev/problems/customer-refresh-too-soon`, with `retryAfter` (whole seconds from 1 to 120, rounded up) and the `Retry-After` header, without any ERP read. An attempt that reached the ERP SHALL consume the window even when it failed. One refresh SHALL read the customer and every valid page of 50 receivables reported by the ERP, each retried at most once, within the shared 15-second deadline.

#### Scenario: Second click on another instance (T06)

- **WHEN** a customer was refreshed through one instance and is refreshed again through another 60 seconds later
- **THEN** the answer is 429 with `retryAfter` 60 and `Retry-After: 60`, with no further ERP read
- **AND** at 120 seconds the refresh answers 200

#### Scenario: Simultaneous requests (T06)

- **WHEN** two instances receive a refresh of the same customer at the same time
- **THEN** exactly one reads the ERP and the other answers 429

#### Scenario: Three pages of receivables (T05)

- **WHEN** the customer's receivables take 3 pages
- **THEN** exactly 4 reads are made and every receivable is stored

#### Scenario: Four pages of receivables (T05)

- **WHEN** the ERP reports 4 pages of receivables
- **THEN** the answer is 200 after 5 reads and all 160 receivables are stored when the pages hold 50, 50, 50 and 10 valid titles within 15 seconds

#### Scenario: One temporary failure (T05)

- **WHEN** a read answers 503 with `Retry-After: 1` and then succeeds
- **THEN** the refresh answers 200

### Requirement: Refresh unavailable

When the ERP is not configured, the synchronization is in cooldown, another write turn is running, the ERP read fails in any way (including no answer within 15 seconds, an invalid payload, an unknown customer or data of another customer) or the write turn is lost, the answer SHALL be 503 of type `https://node-boilerplate.dev/problems/customer-refresh-unavailable` with `record`, the stored record as the record read gives it, and no customer or receivable SHALL change. With the ERP not configured, in cooldown or with a turn running, there SHALL be no ERP read and the refresh window SHALL NOT be consumed. When the ERP answers 429 with a wait, the refresh SHALL record that wait as the synchronization cooldown, extending and never shortening it, capped at 5 minutes.

#### Scenario: ERP outage (T07)

- **WHEN** the ERP answers 503 on the customer read or on the second receivables page
- **THEN** the answer is 503 with the stored record and its previous `dataAsOf`, nothing is stored, and a new request 60 seconds later answers 429 with `retryAfter` 60

#### Scenario: Invalid ERP data (T04)

- **WHEN** the ERP answers another customer code, a title of another customer, an invalid payload or 404
- **THEN** the answer is 503 with the stored record and nothing is stored

#### Scenario: ERP error or silence (T20)

- **WHEN** the ERP answers 500 or does not answer within 15 seconds
- **THEN** the answer is 503 with `record` and nothing is stored

#### Scenario: Synchronization cooldown (T08)

- **WHEN** a rate-limit cooldown is active
- **THEN** the answer is 503 with the record and no ERP read, and a refresh right after the cooldown ends succeeds

#### Scenario: ERP rate limit (T21)

- **WHEN** the ERP answers 429 with `Retry-After: 30` to a refresh
- **THEN** the answer is 503 with the record, the synchronization cooldown ends 30 seconds later and no other status field changes
- **AND** until it ends, a refresh of another customer answers 503 with no ERP read and without consuming its window, and a triggered round reports cooling down without calling the ERP
- **AND** a wait above 5 minutes is recorded as 5 minutes

#### Scenario: A synchronization round is running (T09)

- **WHEN** a round holds the turn
- **THEN** the answer is 503 with no ERP read, the round keeps its turn and the window is not consumed
- **AND** after any successful or failed refresh the turn is free and synchronization checkpoints, run records and status are unchanged, except the cooldown recorded after an ERP 429

#### Scenario: The turn is lost during the ERP read (T17)

- **WHEN** the refresh loses its turn while reading the ERP
- **THEN** the answer is 503 with `record`, nothing is stored and the data time does not advance

#### Scenario: The turn cannot be released (T18)

- **WHEN** releasing the turn fails after a successful refresh
- **THEN** the answer is still 200 and one warning with a fixed message and no customer data is logged

#### Scenario: ERP not configured (T14)

- **WHEN** the ERP address or key is missing
- **THEN** the answer is 503 with the stored record and no refresh attempt is kept

### Requirement: Refresh failures expose nothing

The refresh SHALL NOT write an ERP response body, the team key, a company name or a CNPJ to its logs. An ERP failure SHALL be logged with the code `CUSTOMER_REFRESH_ERP_FAILED`, the read that failed, the failure kind and any HTTP status and page. A storage failure, or a stored record that breaks its schema, SHALL be answered with a generic 500, and the data time SHALL NOT advance.

#### Scenario: ERP error body (T13)

- **WHEN** the ERP answers an error whose body holds a marker text
- **THEN** the log has `CUSTOMER_REFRESH_ERP_FAILED` with kind and status, and neither the marker, the key, the company name nor the CNPJ

#### Scenario: The atomic write uses its ten-second budget

- **WHEN** storing a complete refresh takes more than five seconds but finishes within the ten-second write budget
- **THEN** the updated record, titles and data time are committed together
- **AND** exceeding the write budget returns a generic 500 and keeps the previous record, titles and data time

#### Scenario: Waiting for a connection counts against the write budget

- **WHEN** the write obtains its database connection after part of the ten-second budget has already passed
- **THEN** the remaining budget, measured after the connection is obtained, bounds the rest of the write
- **AND** the write is abandoned and rolled back when the deadline passes, even when no single statement reaches its own limit, instead of running its remaining statements to the end
- **AND** the response is the same generic 500 and the previous record, titles and data time are kept

#### Scenario: Storage failure while saving titles (T11)

- **WHEN** saving receivables fails with a storage error quoting the company name and CNPJ
- **THEN** the answer is 500, the data time is unchanged, the turn is released and the log holds neither value

#### Scenario: A later title write fails

- **GIVEN** a previously refreshed customer and a new ERP snapshot with 120 titles, a different limit and a different seller
- **WHEN** saving the new snapshot fails after the first 50 title writes
- **THEN** the refresh returns 500 and a subsequent read gives the entire previous record, with the original titles, seller, credit limit and data time

#### Scenario: Stored record breaks its schema (T19)

- **WHEN** the record to be sent with a 503 does not satisfy its schema
- **THEN** the request fails as a server error with a fixed message that carries no record value

## MODIFIED Requirements

### Requirement: Customer record and credit figures

A signed-in SELLER, MANAGER or FINANCE user SHALL be able to open one customer by its code and receive `access`, `titles`, `code`, `companyName`, `cnpj`, `city`, `state`, `segment`, `seller`, `status`, `creditLimitCents`, `openCents`, `overdueCents`, `availableCents`, `overdueReceivables`, `newOrder`, `asOf` and `dataAsOf`, with money as integer cents (RN-13). For `FULL` access, a receivable with a paid date SHALL count in neither `openCents` nor `overdueCents`, whatever status the ERP stored for it. Among unpaid receivables, one due before `asOf` SHALL count in `overdueCents` and one due on or after `asOf` SHALL count in `openCents`. `availableCents` SHALL equal `creditLimitCents` minus `openCents` minus `overdueCents` (RN-01) and MAY be negative. Receivables of other customers SHALL NOT count. `asOf` SHALL be today's date in Recife as `YYYY-MM-DD`. `dataAsOf` SHALL be, in both access modes, the time of the data: the later of the last completed synchronization and the last successful refresh of this customer, as a UTC ISO 8601 timestamp, or null when neither exists. The code SHALL be matched exactly and SHALL have 1 to 64 characters.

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

#### Scenario: The record tells how old its data is (T02)

- **WHEN** a record is opened after a completed synchronization and a successful refresh of that customer, in either order
- **THEN** `dataAsOf` is the later of the two times, in a `FULL` and in a `FORMER_SELLER` record

#### Scenario: Data without a known time (T02)

- **WHEN** a record is opened before any synchronization completed and without a successful refresh of that customer
- **THEN** `dataAsOf` is null

### Requirement: Access by role

The search, the record read and the refresh SHALL require a valid session. Without a session, with an invalid token or with an expired session the answer SHALL be 401 `application/problem+json`. A user with the ADMIN role SHALL receive 403 on all three.

#### Scenario: Anonymous, invalid or expired session

- **WHEN** a caller without a token, with an invalid token or with an expired session calls the search, the record or the refresh
- **THEN** each answer is 401 `application/problem+json`

#### Scenario: Administrator

- **WHEN** an ADMIN user calls the search, the record or the refresh
- **THEN** each answer is 403 `application/problem+json`

#### Scenario: Manager and finance

- **WHEN** a MANAGER or FINANCE user calls the search, the record or the refresh
- **THEN** each answer is 200

### Requirement: Stored data only and no personal data in logs or errors

The search and the record read SHALL answer from the portal's stored data and SHALL NOT call the ERP (RN-14, RN-15); the customer refresh is the only customer operation that calls it. The system SHALL NOT write the search text, a CNPJ or a company name to its logs, on success or on failure. A failure SHALL be answered with 500 `application/problem+json` with a generic detail and without a stack trace or customer data.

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

Every successful answer SHALL contain exactly the documented keys and no other field, even if an internal layer produces more. An answer, or the session data read after the role guard, that does not satisfy its schema SHALL be treated as a server failure (500), never as a client validation error (400). The published API contract SHALL document the refresh with the answers 200, 400, 401, 403, 404, 429, 500 and 503. A search and a record read SHALL each answer within 2000 milliseconds with about 150 customers, 600 receivables and recorded transfers for a third of the customers stored, with recorded transfers for a third of the customers (US-004).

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

#### Scenario: Published refresh contract (T15)

- **WHEN** a client reads the published OpenAPI document
- **THEN** the refresh is documented with 200, 400, 401, 403, 404, 429, 500 and 503, and `dataAsOf` appears in both record access modes
