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

The seed SHALL create 6 fictional contracts numbered `DEMO-NNN` for customers C0001..C0006 with dates relative to the seed day, covering all four situations, an amendment and an auto-renewal. A contract whose customer does not exist MUST be skipped with a warning naming the customer code, the seed MUST still create the users and exit 0, and rerunning MUST leave existing contracts unchanged. The seed MUST NOT contain real numbers, CNPJs or names.

#### Scenario: All customers exist

- **WHEN** the seed runs with customers C0001..C0006, twice
- **THEN** 6 contracts and the 4 users exist and the second run changes nothing

#### Scenario: Some customers missing

- **WHEN** only C0001..C0003 exist
- **THEN** 3 contracts exist, one warning per missing code is written, the users exist and the exit code is 0

#### Scenario: Seed content

- **WHEN** the seed data is built for a fixed day
- **THEN** it has 6 contracts covering the four situations, an amendment and an auto-renewal, numbers matching DEMO-NNN, and no CNPJ-like value, `CF-` number or cnpj field

### Requirement: Real contracts are imported locally, all or nothing

The `import:contracts` command SHALL read a JSON file (default `analysis/data/contracts.json`, git-ignored) of strict rows, validate everything first, and write all rows in one transaction, updating by number so reruns do not duplicate. Any invalid row, duplicate number, unknown customer code, missing file or invalid JSON MUST exit 1 with nothing written. Output MUST be one line of counts, or the kind of problem with field paths or counts, never a value from the file.

#### Scenario: Valid file, run twice

- **WHEN** a valid file of 3 rows with existing customers is imported twice, and a row is then changed
- **THEN** 3 rows exist, none duplicated, the changed row is updated and dates read back as written

#### Scenario: Invalid input writes nothing

- **WHEN** the file has a bad date, an unknown key, a minimum volume of 2147483648, a duplicate number, an unknown customer, is missing or is not JSON
- **THEN** the exit code is 1, no row is written (including valid rows) and the output contains no value from the file

#### Scenario: Write failure

- **WHEN** the database fails while writing
- **THEN** the error is generic and no contract number reaches the output
