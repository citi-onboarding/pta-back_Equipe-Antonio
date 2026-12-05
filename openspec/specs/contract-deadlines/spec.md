# contract-deadlines Specification

## Purpose

Lets the sales manager see every supply contract with its notice deadline and a situation computed by the server, so renewal notice deadlines are not missed.

## Requirements

### Requirement: Contracts are stored with their commercial terms

The system SHALL store each supply contract with a unique number, its customer, start date, end date, notice days, auto-renewal flag, payment terms in days, minimum monthly volume in integer cents and an amendment flag. The system MUST NOT store the notice deadline or the situation. Invalid rows (duplicate number, unknown customer, end before start, negative notice days, payment terms or minimum volume) MUST be rejected by the database.

#### Scenario: Table shape

- **WHEN** the database is migrated
- **THEN** the contracts table has date columns for start and end, integer cents for the minimum volume and a creation timestamp with a default

#### Scenario: Invalid rows are rejected

- **WHEN** a row repeats a number, references an unknown customer, ends before it starts, or has a negative notice, payment term or minimum volume
- **THEN** the database rejects each of them

### Requirement: The end date is the last day of validity

The stored end date SHALL be the last day of validity and, when the contract has an amendment, the end date of the most recent amendment. On the end date the contract is still in force; it is expired only from the next day.

#### Scenario: End date is today

- **WHEN** the end date is today in Recife and the notice deadline has passed
- **THEN** the situation is "notice_overdue", not "expired"

#### Scenario: End date was yesterday

- **WHEN** the end date is the day before today in Recife
- **THEN** the situation is "expired"

### Requirement: Notice deadline follows RN-11

The notice deadline SHALL be the end date minus the notice days, using the Recife calendar. Auto-renewal and amendment flags MUST NOT change the formula.

#### Scenario: Amendment end date is used

- **WHEN** a contract has an amendment ending 2027-02-15 and 60 notice days
- **THEN** the notice deadline is 2026-12-17

#### Scenario: Plain contract

- **WHEN** a contract ends 2027-07-15 with 90 notice days
- **THEN** the notice deadline is 2027-04-16

#### Scenario: Flags do not change the result

- **WHEN** two contracts differ only in auto-renewal, or only in the amendment flag
- **THEN** both get the same deadline and the same situation

#### Scenario: Calendar edges

- **WHEN** a contract ends 2027-03-01 with 1 notice day, or 2028-03-01 with 1 day, or 2027-01-15 with 30 days
- **THEN** the deadlines are 2027-02-28, 2028-02-29 and 2026-12-16

### Requirement: Situation has four states

Taking today as the Recife civil date, the system SHALL classify each contract as: "expired" when today is after the end date; otherwise "notice_overdue" when the deadline is before today; otherwise "notify_by" when the deadline is at most the warning window (default 30 days, configurable) away; otherwise "on_track". Auto-renewal does not change this.

#### Scenario: Boundaries with a 30-day window

- **WHEN** today is 2026-11-30 and the deadline is 2026-12-31, 2026-12-30, 2026-12-01, 2026-11-30 or 2026-11-29
- **THEN** the situations are on_track, notify_by, notify_by, notify_by and notice_overdue

#### Scenario: Expired and overdue

- **WHEN** the deadline is 2026-11-20 and the end is 2026-12-20, or the end is 2026-10-31
- **THEN** the situations are notice_overdue and expired

#### Scenario: Notice zero ending today

- **WHEN** notice days is 0 and the end date is today
- **THEN** the situation is notify_by

#### Scenario: Auto-renewal after the end

- **WHEN** a contract has auto-renewal and its end date is in the past
- **THEN** the situation is expired

#### Scenario: Custom warning window

- **WHEN** the warning window is 10 days
- **THEN** a deadline 11 days away is on_track and one 10 days away is notify_by

#### Scenario: Warning window configuration

- **WHEN** the variable is unset or empty, "45", or one of "0", "-1", "abc", "366"
- **THEN** the window is 30, 45, and a configuration error respectively

#### Scenario: Today is the Recife day

- **WHEN** a contract has deadline 2026-11-30 and the clock reads 2026-12-01T01:30:00Z, then 2026-12-01T03:00:00Z
- **THEN** the answers say as-of 2026-11-30 with notify_by, then as-of 2026-12-01 with notice_overdue

### Requirement: Manager lists contracts ordered by deadline

`GET /api/v1/contracts` SHALL answer a MANAGER with `asOf` and a list of contracts ordered by ascending notice deadline (past deadlines first), ties by number. Each item MUST have exactly: number, customer (code, company name), endsOn, noticeDeadline, situation and hasAmendment. Dates are `YYYY-MM-DD`. The response MUST NOT contain CNPJ, payment terms or minimum volume.

#### Scenario: Ordered list

- **WHEN** contracts are stored out of order, two sharing a deadline
- **THEN** they come ordered by deadline and then by number

#### Scenario: Real database answer

- **WHEN** a manager calls the route with one contract per situation, one with an amendment
- **THEN** the body has the Recife as-of date, customer names from the customers table, the four situations in deadline order and none of the excluded fields

#### Scenario: Documented contract

- **WHEN** the OpenAPI document is generated
- **THEN** the route is documented with bearer auth, responses 200, 401 and 403, and the four-value situation enum

### Requirement: Only managers can read contracts

The system MUST answer 403 to SELLER, FINANCE and ADMIN and 401 without a session, without exposing any contract number or company name.

#### Scenario: Other roles

- **WHEN** a seller, finance user or admin calls the route
- **THEN** the answer is 403 and the body holds no contract number or company name

#### Scenario: No session

- **WHEN** the route is called without a session
- **THEN** the answer is 401

### Requirement: Failures are generic

When reading fails or the computed data does not match the response schema, the system SHALL answer a generic 500 problem without company names, numbers or database messages, and MUST NOT log them.

#### Scenario: Database error carries a name

- **WHEN** the read fails with an error mentioning a company name
- **THEN** the answer is a generic 500 problem and neither body nor logs contain the name

### Requirement: Demo contracts are seeded

Outside production, the seed SHALL write six fictional contracts numbered `DEMO-001` to `DEMO-006` for the ERP customers C0001 to C0006, with terms relative to the seed day that cover the four situations, an amendment and an auto-renewal. The seed MUST NOT create or change any customer. Before writing any contract it MUST check that all six customers exist; when any is missing it MUST write no contract and exit 1 with `Demo contracts need ERP customers C0001 to C0006; N are missing. Run pnpm sync:erp before pnpm db:seed.`, where N is the number of missing customers. The test accounts are written before this check and remain. Every run MUST rewrite all terms of the six demo contracts with that day's values, and MUST NOT change any contract whose number is not one of them. The seed sources MUST NOT contain a real contract number or a CNPJ.

#### Scenario: All customers exist

- **WHEN** the seed runs twice on the same day with customers C0001 to C0006
- **THEN** six demo contracts linked to C0001 to C0006 and the four test accounts exist, no customer is added, and the second run changes nothing

#### Scenario: Some customers missing

- **WHEN** the seed runs with C0006 missing
- **THEN** the exit code is 1, the message reports 1 missing customer, no contract exists, the four test accounts exist and no customer is added

#### Scenario: Demo terms are refreshed

- **WHEN** the demo contracts hold the terms of an earlier day, or a changed customer or minimum volume, and the seed runs today
- **THEN** every demo contract holds exactly the terms built for today

#### Scenario: Other contracts are untouched

- **WHEN** a contract whose number does not start with `DEMO-` exists and the seed runs
- **THEN** that contract is unchanged

#### Scenario: Seed content

- **WHEN** the seed data is built for a fixed day and the seed sources are read
- **THEN** the data covers the four situations, an amendment and an auto-renewal, the numbers match `DEMO-NNN`, and no source holds a `CF-` number, a formatted CNPJ or 14 consecutive digits

### Requirement: Real contracts are imported locally, all or nothing

The `import:contracts` command SHALL read a JSON file of strict rows, validate everything first, and write all rows in one transaction, updating by number so reruns do not duplicate. The file is the optional positional argument (default `secrets/contracts.json`, git-ignored, the path of the production guide), and `--confirm-production` may come before or after it. The command targets production when `NODE_ENV=production` or when the host of `DATABASE_URL` is not `localhost`, `127.0.0.1` or `[::1]` (so a remote staging database counts too); then, without `--confirm-production`, it MUST exit 1 with `Production requires --confirm-production.` before reading the file or the database. An unknown option, a repeated option or a second file MUST exit 2 with a usage line and read nothing. Any invalid row, duplicate number, unknown customer code, missing file or invalid JSON MUST exit 1 with nothing written. A database failure while reading or writing MUST exit 1 with `the database could not be read or written` and no detail of the error. Output MUST be one line of counts, or the kind of problem with field paths or counts, never a value from the file.

#### Scenario: Valid file, run twice

- **WHEN** a valid file of 3 rows with existing customers is imported twice, and a row is then changed
- **THEN** 3 rows exist, none duplicated, the changed row is updated and dates read back as written

#### Scenario: Invalid input writes nothing

- **WHEN** the file has a bad date, an unknown key, a minimum volume of 2147483648, a duplicate number, an unknown customer, is missing or is not JSON
- **THEN** the exit code is 1, no row is written (including valid rows) and the output contains no value from the file

#### Scenario: Write failure

- **WHEN** the database fails while writing
- **THEN** the exit code is 1, the output is the generic database message and no contract number or error detail reaches it

#### Scenario: Read failure

- **WHEN** the database fails while reading the customers
- **THEN** the exit code is 1, the output is the generic database message, no error detail reaches it and nothing is written

#### Scenario: Production without confirmation

- **WHEN** the command runs with `NODE_ENV=production`, or with `NODE_ENV=development` and a database host such as `db.example.com`, and a valid file but without `--confirm-production`
- **THEN** the exit code is 1, the output is `Production requires --confirm-production.` and nothing is read or written

#### Scenario: Local database outside production

- **WHEN** the command runs outside production against `localhost`, `127.0.0.1` or `[::1]` without `--confirm-production`
- **THEN** the file is imported

#### Scenario: Confirmation in any position

- **WHEN** the command runs in production with `--confirm-production` before or after the file path
- **THEN** the file is imported and the exit code is 0; and with `--confirm-production` alone, the default file `secrets/contracts.json` is used

#### Scenario: Invalid arguments

- **WHEN** the command runs with an unknown option, a repeated option or two file paths
- **THEN** the exit code is 2, the output is the usage line and nothing is read or written

### Requirement: Contract dates produce a representable deadline

Stored and imported contract terms MUST produce a notice deadline in the inclusive range 0001-01-01 through 9999-12-31. The import MUST also reject a start date before 0001-01-01. An invalid import MUST write nothing and MUST NOT reveal input values.

#### Scenario: Deadline before the supported range

- **WHEN** a contract ending on 0001-01-01 has one notice day
- **THEN** storage and import reject it

#### Scenario: Extreme notice days

- **WHEN** a contract ending on 2027-01-01 has 2147483647 notice days
- **THEN** storage rejects it without affecting other contracts

#### Scenario: Earliest supported deadline

- **WHEN** a contract ending on 0001-01-02 has one notice day
- **THEN** the terms are accepted and the deadline is 0001-01-01

#### Scenario: Start date before the supported range

- **WHEN** an imported row starts on 0000-06-01
- **THEN** the import rejects the file naming only the field path `0.startsOn`, without the value, while a row starting on 0001-01-01 is accepted
