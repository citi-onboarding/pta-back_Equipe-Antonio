## MODIFIED Requirements

### Requirement: Situation has four states

Taking today as the Recife civil date, the system SHALL classify each contract as: "renewed_automatically" when today is after the recorded end date and auto-renewal is true; otherwise "expired" when today is after the recorded end date; otherwise "notice_overdue" when the deadline is before today; otherwise "notify_by" when the deadline is at most the contract's effective warning window away; otherwise "on_track". The recorded end and notice deadline SHALL remain unchanged for automatic renewal; no new end date is inferred without an amendment or confirmation. The effective warning window SHALL be 60 calendar days when the monthly minimum exceeds 5,000,000 cents and the configured warning window (default 30 calendar days) otherwise.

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
- **THEN** the situation is renewed_automatically, and the recorded end date and notice deadline remain unchanged

#### Scenario: Custom warning window

- **WHEN** the monthly minimum is at most 5,000,000 cents and the configured warning window is 10 days
- **THEN** a deadline 11 days away is on_track and one 10 days away is notify_by

#### Scenario: Warning window configuration

- **WHEN** the variable is unset or empty, "45", or one of "0", "-1", "abc", "366"
- **THEN** the window is 30, 45, and a configuration error respectively

#### Scenario: Today is the Recife day

- **WHEN** a contract has deadline 2026-11-30 and the clock reads 2026-12-01T01:30:00Z, then 2026-12-01T03:00:00Z
- **THEN** the answers say as-of 2026-11-30 with notify_by, then as-of 2026-12-01 with notice_overdue

#### Scenario: Monthly minimum crosses the higher-volume threshold

- **WHEN** two contracts have the same valid end date and notice deadline and monthly minimums of 5,000,000 and 5,000,001 cents
- **THEN** they enter notify_by inclusively at 30 and 60 days before the deadline under the default configuration
- **AND** changing the configured window to 10 days changes only the first threshold
