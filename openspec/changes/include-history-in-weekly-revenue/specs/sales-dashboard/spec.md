## MODIFIED Requirements

### Requirement: Weekly revenue of a closed week

The response SHALL contain `week` and `previousWeek` (each with `start` and `end` dates as `YYYY-MM-DD`), `totalCents`, `previousTotalCents`, `bySeller` and `byState`. Each total SHALL be the integer sum of `amountCents` of every receivable whose issue date falls from Monday to Sunday of that week, counting each receivable once, whatever its payment state. Receivables issued before 2026-10-01 SHALL come from the loaded spreadsheet history, and receivables issued on or after 2026-10-01 SHALL come from the ERP copy (RN-17). A title SHALL be counted at most once: when the ERP copy holds a title issued on or after 2026-10-01, a spreadsheet receivable with the same number and the same customer code SHALL NOT be added, and a spreadsheet receivable whose number the ERP holds for another customer SHALL be added. A receivable SHALL be attributed to its customer's current seller and to its customer's state, whichever source it comes from. Receivables whose customer is not in the local customer copy SHALL be left out of every figure, so each total equals the sum of its breakdown entries. `bySeller` and `byState` SHALL contain one entry for every seller or state with revenue in either week, with zero in the week without revenue, ordered by `totalCents` descending and then by name ascending.

#### Scenario: Totals and breakdowns of the default week

- **WHEN** a manager requests the weekly revenue on Monday 2026-11-30 in Recife, and receivables of customers from two sellers and two states were issued in the weeks of 2026-11-23 and 2026-11-16
- **THEN** `totalCents` and `previousTotalCents` equal the sums of the receivables issued in each week, and each `bySeller` and `byState` entry carries that seller's or state's sums for both weeks

#### Scenario: Week boundaries

- **WHEN** receivables were issued on Monday 2026-11-23, on Sunday 2026-11-29, on Sunday 2026-11-22 and on Monday 2026-11-30, and the week of 2026-11-23 is requested
- **THEN** the Monday 2026-11-23 and Sunday 2026-11-29 receivables count in `totalCents`, the Sunday 2026-11-22 receivable counts in `previousTotalCents`, and the Monday 2026-11-30 receivable counts in neither

#### Scenario: Each receivable counts once

- **WHEN** one customer has two distinct receivables issued in the same week, one paid and one unpaid
- **THEN** both amounts are added once each to that week's total and to that customer's seller and state entries

#### Scenario: A week before the ERP comes from the spreadsheet history

- **WHEN** a manager requests `weekStart=2026-09-21`, and the spreadsheet history holds receivables of 15230000 cents issued from 2026-09-21 to 2026-09-27 and receivables issued from 2026-09-14 to 2026-09-20
- **THEN** `totalCents` is 15230000, `previousTotalCents` is the sum of the receivables issued from 2026-09-14 to 2026-09-20, and both appear in the seller and state breakdowns

#### Scenario: A week across 2026-10-01 joins both sources

- **WHEN** the week of 2026-09-28 is requested, the spreadsheet history holds receivables issued on 2026-09-28 and 2026-09-30, and the ERP copy holds receivables issued on 2026-10-01 and 2026-10-04
- **THEN** `totalCents` is the sum of those four receivables, each counted once

#### Scenario: A title in both sources counts once, from the ERP

- **WHEN** title number 5001 is in the spreadsheet history issued on 2026-09-30 for 70000 cents and in the ERP copy issued on 2026-10-01 for 72000 cents, and the week of 2026-09-28 is requested
- **THEN** `totalCents` includes 72000 cents for that title and not the 70000 cents of the spreadsheet copy

#### Scenario: A number reused for another customer keeps both titles

- **WHEN** title number 5005 is in the spreadsheet history issued on 2026-09-30 for customer `C0001` for 60000 cents, and in the ERP copy issued on 2026-10-01 for customer `C0003` for 65000 cents, and the week of 2026-09-28 is requested
- **THEN** `totalCents` includes both 60000 and 65000 cents

#### Scenario: Each source counts only its own period

- **WHEN** the ERP copy holds a receivable issued on 2026-09-30, and the spreadsheet history holds another receivable with the same number issued on 2026-09-30
- **THEN** the week of 2026-09-28 counts that title once, from the spreadsheet history, and never the ERP copy issued before 2026-10-01

#### Scenario: Spreadsheet revenue follows the current seller

- **WHEN** a spreadsheet receivable issued on 2026-09-22 belongs to a customer whose current seller code is `Carla Menezes`, and the week of 2026-09-21 is requested
- **THEN** its amount appears under the `bySeller` entry `Carla Menezes` and under that customer's current state

#### Scenario: Revenue follows the current seller

- **WHEN** a customer's current seller code is `Carla Menezes` and the customer has a receivable issued in the requested week
- **THEN** the amount appears under the `bySeller` entry whose `seller` is `Carla Menezes`, the customer's seller code exactly as copied from the ERP

#### Scenario: Seller with revenue only in the previous week

- **WHEN** a seller has receivables issued only in the previous week
- **THEN** that seller's `bySeller` entry has `totalCents` 0 and the previous week's sum in `previousTotalCents`

#### Scenario: Breakdown ordering

- **WHEN** the breakdown entries have different `totalCents`, and two entries have the same `totalCents`
- **THEN** entries come in `totalCents` descending order, and the tied entries come by `seller` or `state` ascending

#### Scenario: Receivable without a local customer

- **WHEN** a receivable issued in the requested week, from the ERP copy or from the spreadsheet history, references a customer code that is not in the local customer copy
- **THEN** its amount is not in `totalCents`, in `bySeller` or in `byState`, and `totalCents` equals the sum of `bySeller` totals and the sum of `byState` totals

#### Scenario: Week without receivables

- **WHEN** no receivable was issued in the requested week or in its previous week
- **THEN** `totalCents` and `previousTotalCents` are 0 and `bySeller` and `byState` are empty lists

### Requirement: Chosen week

The client SHALL be able to choose a week with the optional `weekStart` query parameter, a `YYYY-MM-DD` calendar date that is a Monday of a closed week. The server SHALL reject with 400 Problem Details a malformed or non-existent date, a day other than Monday, a week that is not yet closed, a repeated parameter, and a week that is not covered. When a spreadsheet receivable issued before 2026-10-01 is loaded at request time, the coverage start SHALL be the earliest issue date among them, a week that ends before it SHALL NOT be covered, and a week that contains the coverage start or starts after it SHALL be accepted, its previous week reporting the receivables loaded for it, zero when there are none. When no spreadsheet receivable issued before 2026-10-01 is loaded, a week SHALL be covered only when it and its previous week start on or after 2026-10-01, the first day of ERP receivables, so the first covered week starts on 2026-10-12. When the server refuses a well-formed Monday because its week is not yet closed or not covered, the Problem Details SHALL carry a `reason` member, `open` or `not_covered`, so that a client never needs to read the `detail` text; the `not_covered` detail SHALL name the coverage start date with the history loaded, and 2026-10-12 without it.

#### Scenario: Another closed week

- **WHEN** a finance user requests the weekly revenue with `weekStart=2026-11-09` on 2026-11-30 in Recife
- **THEN** the response reports `week` from `2026-11-09` to `2026-11-15` and `previousWeek` from `2026-11-02` to `2026-11-08`, with the sums of those weeks

#### Scenario: A week before 2026-10-12 with the history loaded

- **WHEN** the earliest loaded spreadsheet receivable was issued on 2025-01-06, and a manager requests `weekStart=2026-09-21`
- **THEN** the server responds 200 with `week` from `2026-09-21` to `2026-09-27` and `previousWeek` from `2026-09-14` to `2026-09-20`

#### Scenario: Earliest covered week

- **WHEN** the earliest loaded spreadsheet receivable was issued on Monday 2025-01-06, and a manager requests `weekStart=2025-01-06`
- **THEN** the server responds 200, and `previousWeek`, from `2024-12-30` to `2025-01-05`, reports 0 cents

#### Scenario: The week that ends the day before the coverage start

- **WHEN** the earliest loaded spreadsheet receivable was issued on Monday 2025-01-06, and a manager requests `weekStart=2024-12-30`
- **THEN** the server responds 400 with Problem Details whose `reason` is `not_covered` and whose detail names `2025-01-06`

#### Scenario: The week that contains a mid-week coverage start

- **WHEN** the earliest loaded spreadsheet receivable was issued on Thursday 2025-01-02, and a manager requests `weekStart=2024-12-30`
- **THEN** the server responds 200, and a request with `weekStart=2024-12-23` responds 400 with `reason` `not_covered`

#### Scenario: Week not fully covered by the ERP

- **WHEN** no spreadsheet receivable is loaded, and a manager requests `weekStart=2026-10-05`, `weekStart=2026-09-28` or `weekStart=2026-09-21`
- **THEN** the server responds 400 with Problem Details whose `reason` is `not_covered` and whose detail names `2026-10-12`, because the week or its previous week starts before 2026-10-01

#### Scenario: Earliest week without the history

- **WHEN** no spreadsheet receivable is loaded, and a manager requests `weekStart=2026-10-12`
- **THEN** the server responds 200 with `previousWeek` from `2026-10-05` to `2026-10-11`

#### Scenario: The weeks around 2026-10-01 with the history loaded

- **WHEN** spreadsheet receivables issued before 2026-09-21 are loaded, and a manager requests `weekStart=2026-10-05` or `weekStart=2026-09-28`
- **THEN** the server responds 200, and the week of 2026-09-28 joins the spreadsheet days before 2026-10-01 and the ERP days from it

#### Scenario: Coverage follows a history load

- **WHEN** a week is refused as `not_covered`, and spreadsheet receivables issued in that week are loaded afterwards
- **THEN** the same request responds 200 without restarting the server

#### Scenario: Day other than Monday

- **WHEN** a manager requests the weekly revenue with `weekStart=2026-11-25`
- **THEN** the server responds 400 with Problem Details

#### Scenario: Malformed or non-existent date

- **WHEN** a manager sends `weekStart` as `2026-11-2`, `23/11/2026`, `abc`, an empty value or `2026-02-30`
- **THEN** the server responds 400 with Problem Details

#### Scenario: Week still open or in the future

- **WHEN** a manager requests `weekStart=2026-11-23` at Sunday 2026-11-29 22:00 in Recife, or `weekStart=2026-12-07` on 2026-11-30
- **THEN** the server responds 400 with Problem Details whose `reason` is `open`

#### Scenario: Repeated week parameter

- **WHEN** a manager sends `weekStart=2026-11-09&weekStart=2026-11-16`
- **THEN** the server responds 400 with Problem Details
