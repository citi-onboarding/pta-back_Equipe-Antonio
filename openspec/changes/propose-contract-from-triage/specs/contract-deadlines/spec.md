## MODIFIED Requirements

### Requirement: The end date is the last day of validity

The stored end date SHALL be the last day of the recorded validity and, when the contract has an amendment, the end date of the most recent amendment. On the end date the recorded term is still in force. From the next day it is expired when auto-renewal is false, or shown as renewed automatically when auto-renewal is true, without inventing a new end date.

#### Scenario: End date is today

- **WHEN** the end date is today in Recife and the notice deadline has passed
- **THEN** the situation is "notice_overdue", not "expired".

#### Scenario: End date was yesterday

- **WHEN** the end date was yesterday in Recife and auto-renewal is false
- **THEN** the situation is "expired".

#### Scenario: Auto-renewal follows a recorded end

- **WHEN** the end date was yesterday in Recife and auto-renewal is true
- **THEN** the situation is "renewed_automatically", while the returned end date remains the recorded one.

### Requirement: Notice deadline follows RN-11

The notice deadline SHALL be the recorded end date minus the notice days, using the Recife calendar. Auto-renewal and amendment flags MUST NOT change the formula. The amendment end date itself SHALL be the latest recorded end, not an inferred date.

#### Scenario: Amendment end date is used

- **WHEN** a contract has an amendment ending 2027-02-15 and 60 notice days
- **THEN** the notice deadline is 2026-12-17.

#### Scenario: Plain contract

- **WHEN** a contract ends 2027-07-15 with 90 notice days
- **THEN** the notice deadline is 2027-04-16.

#### Scenario: Flags do not change the result

- **WHEN** two contracts have the same recorded end and notice days but differ in auto-renewal or amendment flags
- **THEN** both have the same deadline; after the end, only the situation may differ by auto-renewal.

#### Scenario: Calendar edges

- **WHEN** a contract ends 2027-03-01 with 1 notice day, or 2028-03-01 with 1 day, or 2027-01-15 with 30 days
- **THEN** the deadlines are 2027-02-28, 2028-02-29 and 2026-12-16.

### Requirement: Situation has four states

Taking today as the Recife civil date, the system SHALL classify each contract as: `renewed_automatically` when today is after the end date and auto-renewal is true; otherwise `expired` when today is after the end date; otherwise `notice_overdue` when the deadline is before today; otherwise `notify_by` when the deadline is at most the warning window (default 30 days, configurable) away; otherwise `on_track`. The recorded end and notice deadline SHALL remain unchanged when the status is `renewed_automatically`; no new end date is inferred without an amendment or confirmation.

#### Scenario: Boundaries with a 30-day window

- **WHEN** today is 2026-11-30 and the deadline is 2026-12-31, 2026-12-30, 2026-12-01, 2026-11-30 or 2026-11-29
- **THEN** the situations are on_track, notify_by, notify_by, notify_by and notice_overdue.

#### Scenario: Expired and overdue

- **WHEN** the deadline is 2026-11-20 and the end is 2026-12-20, or the end is 2026-10-31 without auto-renewal
- **THEN** the situations are notice_overdue and expired.

#### Scenario: Notice zero ending today

- **WHEN** notice days is 0 and the end date is today
- **THEN** the situation is notify_by.

#### Scenario: Auto-renewal after the end

- **WHEN** a contract has auto-renewal and its recorded end date is in the past
- **THEN** the situation is renewed_automatically and the recorded end and notice deadline are not replaced by guessed dates.

#### Scenario: Custom warning window

- **WHEN** the warning window is 10 days
- **THEN** a deadline 11 days away is on_track and one 10 days away is notify_by.

#### Scenario: Warning window configuration

- **WHEN** the variable is unset or empty, "45", or one of "0", "-1", "abc", "366"
- **THEN** the window is 30, 45, and a configuration error respectively.

#### Scenario: Today is the Recife day

- **WHEN** a contract has deadline 2026-11-30 and the clock reads 2026-12-01T01:30:00Z, then 2026-12-01T03:00:00Z
- **THEN** the answers say as-of 2026-11-30 with notify_by, then as-of 2026-12-01 with notice_overdue.

### Requirement: Manager lists contracts ordered by deadline

`GET /api/v1/contracts` SHALL answer a MANAGER with `asOf` and a list of contracts ordered by ascending notice deadline (past deadlines first), ties by number. Each item MUST have exactly: number, customer (code, company name), endsOn, noticeDeadline, situation and hasAmendment. Dates are `YYYY-MM-DD`. The response MUST NOT contain CNPJ, payment terms or minimum volume.

#### Scenario: Ordered list

- **WHEN** contracts are stored out of order, two sharing a deadline
- **THEN** they come ordered by deadline and then by number.

#### Scenario: Real database answer

- **WHEN** a manager calls the route with one contract per situation, one with an amendment
- **THEN** the body has the Recife as-of date, customer names from the customers table, the five situations in deadline order and none of the excluded fields.

#### Scenario: Documented contract

- **WHEN** the OpenAPI document is generated
- **THEN** the route is documented with bearer auth, responses 200, 401 and 403, and the five-value situation enum.

## ADDED Requirements

### Requirement: Operator import cannot overwrite a manager-confirmed contract

Once any contract proposal has been confirmed through the manager flow, the legacy `import:contracts` command MUST refuse to run again and MUST write no contract, including when import and confirmation race. It SHALL report only a fixed safe category, without contract numbers or proposal evidence. The import's existing all-or-nothing and production-confirmation rules continue to apply.

#### Scenario: Import after confirmation

- **WHEN** an operator runs a valid contract import after a proposal has been confirmed
- **THEN** the command exits unsuccessfully, changes no contract and reveals no contract or evidence value.

#### Scenario: Import racing with confirmation

- **WHEN** import and manager confirmation operate concurrently
- **THEN** no import operation overwrites a manager-confirmed contract; the resulting contract and proposal decision remain consistent.

#### Scenario: Import before any confirmation

- **WHEN** a valid import runs while no proposal has been confirmed
- **THEN** its existing atomic upsert behavior remains available.

#### Scenario: Import guard survives source PDF deletion

- **WHEN** the source triage PDF has been physically deleted after a proposal was confirmed
- **THEN** the confirmed decision still protects manager-created contracts from the legacy import.
