# churn-risk-list Specification

## Purpose

Shows which active customers are at risk of stopping buying, to the manager and
to the seller responsible for each one, and records that a contact was made.

Tags (T01 to T17) in scenario names point to the test table of task S3-01.

## Requirements

### Requirement: Churn data is stored with a closed vocabulary

The system SHALL store churn scores and contact marks, and MUST reject a stored
score whose band is not `high`, `medium` or `low` or whose source is not `model`
or `days_rule`. The schema change MUST only create new tables.

#### Scenario: Unknown band or source is rejected (T01)

- **WHEN** migrations run on an empty database and a score with band `urgent` or source `x` is inserted
- **THEN** both churn tables exist, the insert is rejected, and the migration contains only table creation

### Requirement: Risk list content

`GET /api/v1/churn-risk` SHALL return `asOf`, `source`, `scoredOn`, `counts`
(`high`, `medium`) and `customers`, each with `customerCode`, `companyName`,
`seller`, `segment`, `band`, `mainReason`, `lastPurchaseOn` (may be `null`),
`revenue12mCents` and `contactedAt` (may be `null`). Seller, company name,
segment and status MUST come from the current customer record. Only active
customers at `high` or `medium` risk SHALL appear.

#### Scenario: Response carries only the contract fields (T16)

- **WHEN** the stored data of a listed customer holds more attributes than the contract
- **THEN** the response carries only the contract fields, and the published API contract describes both churn routes with their role errors

### Requirement: Provisional days rule

While no model score exists, the system SHALL classify each active customer by
the days between the last issued title and `asOf`: 60 to 89 is `high`, 30 to 59
is `medium`, below 30 is not listed. A customer at 90 days or more is lost
(RN-18) and MUST NOT appear in the list or in the counts. A customer with no
title MUST NOT be listed. `mainReason` SHALL read `Sem comprar há N dias`, `source` SHALL be
`days_rule` and `scoredOn` SHALL equal `asOf`. Days-rule results MUST NOT be
stored.

#### Scenario: Band cuts and exclusions (T02)

- **WHEN** a manager lists with no model score, customers last billed 29, 30, 59, 60, 89, 90 and 95 days ago, one never billed, and one blocked and one inactive customer billed 70 days ago
- **THEN** 89 and 60 are `high`, 59 and 30 are `medium`, the other six are absent, counts are 2 and 2, and the order is 89, 60, 59, 30

#### Scenario: Lost customer leaves the list at 90 days (T02)

- **WHEN** a manager lists with no model score, one active customer last billed 89 days ago and one last billed 90 days ago
- **THEN** the first is `high` and the second is absent from the list and from the counts

### Requirement: Imported model scores replace the days rule

When any model score exists, `source` SHALL be `model` for every caller and
`scoredOn` SHALL be the date of the imported file. Band and reason MUST be the
imported values, never recalculated: the 90-day cut of the days rule does not
apply. Customers without a score and `low` scores MUST NOT appear in the list or
in the counts.

#### Scenario: Model scores are served as imported (T04)

- **WHEN** a manager lists with high, medium and low scores, one active customer without a score and one blocked customer scored high
- **THEN** only the active high and medium customers appear, with the stored band and reason even when their days would say otherwise, and `low` is absent from items and counts

### Requirement: Last purchase and twelve-month revenue

`lastPurchaseOn` SHALL be the latest issue date of the customer's billed titles
up to `asOf`. `revenue12mCents` SHALL sum the billed titles issued after one
year before `asOf` and up to `asOf`, counting each title once: ERP titles from
2026-10-01, spreadsheet history before it (RN-17).

#### Scenario: Window and duplicate titles (T03)

- **WHEN** a customer has an ERP title from 2026-10-01 on, an older history title, a history title repeating an ERP title, a title issued exactly one year before `asOf`, one the day after that and one dated after `asOf`
- **THEN** each title counts once, the exactly-one-year and future ones are excluded, the next-day one is included, and `lastPurchaseOn` ignores the future one

### Requirement: Business day in Recife

`asOf` and every day count SHALL use the civil date in Recife (ADR-0008).

#### Scenario: Late evening in Recife (T14)

- **WHEN** the list is read at 22:00 in Recife, already the next day in UTC
- **THEN** `asOf` and the day counts use the Recife date

### Requirement: Order of the list

The list SHALL put `high` before `medium` and, inside a band, order by oldest
`lastPurchaseOn`, then larger `revenue12mCents`, then `customerCode` in
code-point order. A `null` `lastPurchaseOn` SHALL come last in its band.

#### Scenario: Ties and missing last purchase (T17)

- **WHEN** model scores include a customer with no title and two customers of the same band and last purchase day
- **THEN** the one with no title shows `lastPurchaseOn: null`, `revenue12mCents: 0` and is last in its band, and the tie orders by revenue then code

### Requirement: Filters and counts

The list SHALL accept `seller` and `segment` (exact match, 1 to 120
characters) and `band` (`high` or `medium`). `counts` MUST follow the
portfolio, `seller` and `segment`, and MUST ignore `band`. Any other `band`
value, a repeated parameter, an empty value or a longer value SHALL be answered
with `400`.

#### Scenario: Filtered list (T05)

- **WHEN** a manager filters a mixed list by `seller`, `segment` and `band=high`
- **THEN** only matching customers appear and counts follow `seller` and `segment` but not `band`

#### Scenario: Invalid filters (T05)

- **WHEN** the query has `band=low`, a repeated parameter, an empty value or a 121-character `seller` or `segment`
- **THEN** the answer is `400`, while a 120-character value is accepted

### Requirement: Portfolio isolation of the list

A `MANAGER` SHALL read every customer. A `SELLER` MUST receive only customers
whose current seller code equals their own, including in `counts`; a `seller`
filter MUST NOT widen that. A seller user without a seller code SHALL receive an
empty list.

#### Scenario: Two portfolios (T06)

- **WHEN** sellers A and B and a seller without a code list, and A also asks for `seller` B
- **THEN** each of A and B gets only their own customers and counts, the third an empty list, and A's filter for B is empty

#### Scenario: Model scores only in another portfolio (T06)

- **WHEN** model scores exist only for B's customers and A lists
- **THEN** A gets `source: model` and an empty list

### Requirement: Recording a contact

`POST /api/v1/churn-risk/{customerCode}/contact` SHALL let a `SELLER` (own
portfolio) or a `MANAGER` (any customer) record a contact with the user and the
time, answering `201` with `customerCode` and `contactedAt`. Each call SHALL add
a mark, and the list SHALL show the latest one by any user.

#### Scenario: Seller and manager mark the same customer (T10)

- **WHEN** a seller marks an own customer and later the manager marks the same one
- **THEN** both get `201`, two marks keep the right users, the list shows the later time, and repeating never fails

### Requirement: Contact is refused outside the portfolio

A `customerCode` longer than 64 characters SHALL be answered with `400`. An
unknown code and another seller's customer MUST be answered with the same `404`
body, and nothing SHALL be recorded. The portfolio MUST be checked at the time
of recording.

#### Scenario: Foreign or unknown customer (T07)

- **WHEN** seller A marks B's customer or an unknown code, or a seller without a code marks any customer, or the manager marks an unknown code
- **THEN** the answer is `404` with the same problem body apart from instance and request id, and nothing is recorded

#### Scenario: Customer moved before the mark (T07)

- **WHEN** a customer listed by A moves to B before A posts the contact
- **THEN** A gets `404` and nothing is recorded

### Requirement: Roles allowed on churn routes

Both routes MUST require a session and the `SELLER` or `MANAGER` role.

#### Scenario: Other roles and anonymous callers (T08)

- **WHEN** `FINANCE` or `ADMIN` call either route, or the call has no session
- **THEN** the answers are `403` and `401`, and nothing is recorded

### Requirement: Failures reveal no customer data

A storage failure SHALL be answered with a generic `500`, and logs MUST NOT
carry company names, customer codes or database messages.

#### Scenario: Database failure (T09)

- **WHEN** storage fails on either route
- **THEN** the answer is a generic `500` and the log carries no customer data or database message

### Requirement: Import of the model score file

`pnpm churn:import [<file>] [--confirm-production]` SHALL read, by default,
`analysis/data/churn/churn-scores.csv`: UTF-8, with the header
`customer_code,band,reason,reason_text,computed_on`, optionally with a byte
order mark or CRLF line ends, and quoted fields. `reason_text` SHALL be stored as
the main reason with its first letter in upper case, and `computed_on` as the
calculation date. `reason` SHALL be validated and not stored.

#### Scenario: File as the model writes it (T13)

- **WHEN** a file with a quoted reason containing commas, also with BOM and CRLF, is imported
- **THEN** the stored reason keeps the commas and accents with a capital first letter, and the date is the same civil day

### Requirement: An invalid file writes nothing

The import MUST refuse the whole file, keeping the previous scores, exiting `1`
with `Nothing was written.`, when it is missing, is not valid UTF-8, has another
header, a broken quote or a wrong column count, no data row or more than 10,000,
a band outside `high|medium|low`, an unknown reason code, a reason text that is
empty, longer than 300 characters or has control or replacement characters, a
code longer than 64 characters, an invalid date, more than one calculation date,
a repeated code or a customer that does not exist. The output MUST name only
rows, fields, kinds of problem and counts, never a value from the file.

#### Scenario: Refused file (T11)

- **WHEN** the file has any one of those defects
- **THEN** the command exits `1`, previous scores are unchanged and no value from the file is printed

#### Scenario: Failure while replacing (T11)

- **WHEN** storing the new scores fails after the old ones were removed
- **THEN** the previous scores remain

### Requirement: An import replaces the previous one as a whole

A successful import SHALL leave exactly the scores of the new file and report
how many were imported. Concurrent imports MUST NOT leave a mix of two files.

#### Scenario: Replace and repeat (T12)

- **WHEN** a valid file B is imported over scores A, and imported again
- **THEN** only B remains, with the same rows apart from the load time

#### Scenario: Concurrent replacement (T12)

- **WHEN** another transaction is replacing the scores while an import runs
- **THEN** the import waits for it and the final scores are exactly those of the import

### Requirement: Import command safety

Against production or a remote database the command MUST require
`--confirm-production` and refuse with exit `1` before reading the file or the
database. Unknown or repeated arguments SHALL exit `2`.

#### Scenario: Guarded target and arguments (T15)

- **WHEN** the database is remote and the confirmation is missing, or the arguments are unknown or repeated
- **THEN** the command exits `1` without reading anything, or `2`; with no file argument it reads the default path
