# sales-dashboard Specification

## Purpose

Give the sales manager and finance the weekly revenue of closed weeks with its comparison and breakdowns, and give each role the list of customers with overdue receivables it is allowed to see, computed on the server from the local copy of the ERP and, for revenue before 2026-10-01, from the loaded spreadsheet history.

## Requirements

### Requirement: Recife business calendar

The service SHALL compute today's date and week boundaries on Recife's civil calendar, at a fixed offset of UTC−3, from the request instant. A business week SHALL run from Monday to Sunday, and a week SHALL count as closed only after the Sunday ends in Recife.

#### Scenario: Sunday night in Recife is already Monday in UTC

- **WHEN** a manager requests the weekly revenue without `weekStart` at 2026-11-30T01:00:00Z (Sunday 2026-11-29 22:00 in Recife)
- **THEN** the response reports `week` from `2026-11-16` to `2026-11-22` and `previousWeek` from `2026-11-09` to `2026-11-15`

#### Scenario: Monday starts in Recife

- **WHEN** a manager requests the weekly revenue without `weekStart` at 2026-11-30T03:00:00Z (Monday 2026-11-30 00:00 in Recife)
- **THEN** the response reports `week` from `2026-11-23` to `2026-11-29` and `previousWeek` from `2026-11-16` to `2026-11-22`

#### Scenario: Overdue date follows Recife

- **WHEN** a manager requests the overdue customers at 2026-11-30T01:00:00Z, and a receivable is due on 2026-11-29 and unpaid
- **THEN** `asOf` is `2026-11-29` and that receivable is not listed, because it is due today in Recife

#### Scenario: Overdue date after midnight in Recife

- **WHEN** a manager requests the overdue customers at 2026-11-30T03:00:00Z, and the same receivable is due on 2026-11-29 and unpaid
- **THEN** `asOf` is `2026-11-30` and that receivable is listed with `daysOverdue` 1

### Requirement: Weekly revenue access

The weekly revenue SHALL be available only to signed-in users with the `MANAGER` or `FINANCE` role. The server SHALL reject every other caller before reading any revenue.

#### Scenario: Manager and finance read the revenue

- **WHEN** a signed-in `MANAGER` or `FINANCE` user requests `GET /api/v1/sales-dashboard/weekly-revenue`
- **THEN** the server responds 200 with the weekly revenue body

#### Scenario: Seller or admin asks for the revenue

- **WHEN** a signed-in `SELLER` or `ADMIN` user requests the weekly revenue
- **THEN** the server responds 403 with Problem Details and no revenue figures

#### Scenario: Anonymous revenue request

- **WHEN** a request for the weekly revenue has no valid session token
- **THEN** the server responds 401 with Problem Details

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

### Requirement: Overdue customers access

The overdue-customers list SHALL be available to signed-in `SELLER`, `MANAGER` and `FINANCE` users. The server SHALL reject `ADMIN` users and anonymous callers before reading any receivable.

#### Scenario: Admin asks for overdue customers

- **WHEN** a signed-in `ADMIN` user requests `GET /api/v1/sales-dashboard/overdue-customers`
- **THEN** the server responds 403 with Problem Details and no customer data

#### Scenario: Anonymous overdue request

- **WHEN** a request for the overdue customers has no valid session token
- **THEN** the server responds 401 with Problem Details

### Requirement: Overdue receivables

A receivable SHALL be overdue when its due date is before today in Recife and it has no payment date, whatever ERP status it carries. Receivables whose customer is not in the local customer copy SHALL be left out. The response SHALL contain `asOf`, today's date in Recife, and `customers`; each customer SHALL carry `customerCode`, `companyName`, `seller` (the customer's seller code as copied from the ERP), `state`, `overdueCents` (integer sum of its overdue amounts), `maxDaysOverdue` and its overdue `receivables`, each with `number`, `amountCents`, `dueOn` and `daysOverdue` (calendar days from the due date to `asOf`).

#### Scenario: Unpaid receivable past due

- **WHEN** a receivable of 1234500 cents due on 2026-10-24 has no payment date, its ERP status is still `EM_ABERTO`, and the request happens on 2026-11-30 in Recife
- **THEN** its customer is listed with that receivable, `daysOverdue` 37, `overdueCents` 1234500 and `maxDaysOverdue` 37

#### Scenario: Receivable due today or later

- **WHEN** an unpaid receivable is due today or after today in Recife
- **THEN** it is not listed

#### Scenario: Receivable paid after its due date

- **WHEN** a receivable is past due, has a payment date later than its due date, and its ERP status is still `VENCIDO`
- **THEN** it is not listed

#### Scenario: Several overdue receivables of one customer

- **WHEN** one customer has two overdue receivables, 10 and 40 days overdue
- **THEN** the customer appears once, with `overdueCents` equal to the sum of both, `maxDaysOverdue` 40, and the receivables ordered by `daysOverdue` descending

#### Scenario: Overdue receivable without a local customer

- **WHEN** an unpaid past-due receivable references a customer code that is not in the local customer copy
- **THEN** no entry for that customer code is listed

#### Scenario: Nothing overdue

- **WHEN** no receivable visible to the caller is overdue
- **THEN** the server responds 200 with `customers` as an empty list

### Requirement: Overdue ordering

Customers SHALL be ordered by `maxDaysOverdue` descending, then by `overdueCents` descending, then by `customerCode` ascending.

#### Scenario: Larger delay first, then larger amount

- **WHEN** customer A is 50 days overdue with 1000 cents, customer B is 50 days overdue with 9000 cents, and customer C is 80 days overdue with 500 cents
- **THEN** the order is C, B, A

### Requirement: Seller portfolio

A `SELLER` SHALL receive only the overdue customers whose seller code equals the seller code stored on that seller's user record at request time. A seller whose user record has no seller code SHALL receive an empty list. `MANAGER` and `FINANCE` SHALL receive every portfolio. No request parameter SHALL select or widen the portfolio; unknown query parameters are ignored.

#### Scenario: Two sellers see only their own customers

- **WHEN** seller A and seller B each have customers with overdue receivables, and seller A requests the overdue customers
- **THEN** the response lists only customers whose seller code is seller A's code, and none of seller B's customers or receivables

#### Scenario: Seller without a seller code

- **WHEN** a signed-in `SELLER` whose user record has no seller code requests the overdue customers while other portfolios have overdue receivables
- **THEN** the server responds 200 with `customers` as an empty list

#### Scenario: Seller tries to choose another portfolio

- **WHEN** seller A requests the overdue customers with `?seller=<seller B code>&sellerCode=<seller B code>`
- **THEN** the response is the same as without those parameters and lists only seller A's customers

#### Scenario: Seller code changes between requests

- **WHEN** a seller's stored seller code changes from A to B between two requests in the same session
- **THEN** the second response lists only portfolio B

#### Scenario: Manager and finance see every portfolio

- **WHEN** a `MANAGER` or `FINANCE` user requests the overdue customers while two portfolios have overdue receivables
- **THEN** customers from both portfolios are listed

### Requirement: Safe errors and published contract

Both routes SHALL only read data. Every error SHALL use Problem Details without internal details, and a database failure SHALL produce a 500 Problem Details response. A response body that does not match its published schema SHALL NOT be sent; the server SHALL answer a generic 500 Problem Details instead, never a client validation error. Request logs of both routes SHALL NOT contain query values, financial figures, customer data or session tokens. The published OpenAPI document SHALL describe both operations, the `weekStart` parameter, the 200 bodies and the 400, 401 and 403 responses as the server applies them.

#### Scenario: Database unavailable

- **WHEN** the database fails while either route is reading
- **THEN** the server responds 500 with a generic Problem Details body that contains no SQL, stack trace or financial figure

#### Scenario: Response outside the contract

- **WHEN** either route computes a body that does not match its published schema, such as a non-integer amount
- **THEN** the server responds 500 with a generic Problem Details body, does not send the computed figures and does not report a validation error of the request

#### Scenario: Request log without business data

- **WHEN** a manager requests the weekly revenue with `weekStart=2026-11-09` and the overdue customers, both answering with figures and customer names
- **THEN** the request log entries carry the method, the path without the query string and the status, and contain neither `2026-11-09`, the figures, the customer names, nor the session token

#### Scenario: Published contract

- **WHEN** a client reads `/openapi.json`
- **THEN** it finds `GET /api/v1/sales-dashboard/weekly-revenue` with the optional `weekStart` parameter and `GET /api/v1/sales-dashboard/overdue-customers`, each with its 200 body schema and Problem Details for 400, 401 and 403 where they apply

### Requirement: Monthly revenue access

The monthly revenue series and the month detail SHALL be available only to signed-in users with the `MANAGER` or `FINANCE` role. The server SHALL reject every other caller before reading any revenue.

#### Scenario: Manager and finance read the monthly revenue

- **WHEN** a signed-in `MANAGER` or `FINANCE` user requests `GET /api/v1/sales-dashboard/monthly-revenue` or `GET /api/v1/sales-dashboard/monthly-revenue/2026-03`
- **THEN** the server responds 200 with the requested body, and both users receive the same figures

#### Scenario: Seller or admin asks for the monthly revenue

- **WHEN** a signed-in `SELLER` or `ADMIN` user requests either monthly route
- **THEN** the server responds 403 with Problem Details and no revenue figures

#### Scenario: Anonymous monthly revenue request

- **WHEN** a request for either monthly route has no valid session token
- **THEN** the server responds 401 with Problem Details

### Requirement: Monthly revenue series

The series response SHALL contain `currentMonth` (the current month on Recife's civil calendar, as `YYYY-MM`), `currentMonthPartial` set to `true` because the current month has not closed, `coverageStart`, `historyPending`, and `months`: one entry for every month from `2025-01` to the current month, in ascending order, including months without revenue. `coverageStart` SHALL be the first day the loaded receivables cover, as `YYYY-MM-DD`: the issue date of the earliest loaded spreadsheet receivable when it is before 2026-10-01, or 2026-10-01 when no spreadsheet receivable before that date is loaded, and never before 2025-01-01. With spreadsheet history, it is the date that bounds the weekly revenue; without it, the month starts on 2026-10-01 while the week waits for 2026-10-12. A month SHALL be covered when its last day is on or after `coverageStart`. Each entry SHALL carry `month` (`YYYY-MM`), `totalCents` and `previousYearCents`. For a month that is not covered, `totalCents` SHALL be `null`, so a history that is not loaded never reads as zero revenue. For a covered month, `totalCents` SHALL be the integer sum of the receivables issued in that month under the same rule as the weekly revenue: receivables before 2026-10-01 from the loaded spreadsheet history and from 2026-10-01 from the ERP copy (RN-17), each title, identified by its number and its customer, at most once with the ERP prevailing (RN-09), so a number the ERP reuses for another customer keeps both titles, whatever the payment state, and without receivables whose customer is not in the local customer copy; a covered month without receivables SHALL answer 0. The month that holds `coverageStart` SHALL answer the sum of its covered days, with `coverageStart` as its only mark, as the weekly revenue keeps the week of the first loaded receivable. `previousYearCents` SHALL be the `totalCents` of the same month one year earlier, and SHALL be `null` when that month is before `2025-01` or is not covered.

#### Scenario: Months from January 2025 to the current month

- **WHEN** a manager requests the series on 2026-12-06 in Recife
- **THEN** `currentMonth` is `2026-12`, `currentMonthPartial` is `true`, and `months` holds 24 entries from `2025-01` to `2026-12` in order

#### Scenario: Previous year beside each month

- **WHEN** the spreadsheet history is loaded from 2025-01-06, and receivables of 41230000 cents were issued in October 2025 and of 39815000 cents in October 2026
- **THEN** the `2025-10` entry has `totalCents` 41230000 and `previousYearCents` `null`, and the `2026-10` entry has `totalCents` 39815000 and `previousYearCents` 41230000

#### Scenario: Month without revenue

- **WHEN** no receivable was issued in a covered month of the range, and none in the same month one year earlier
- **THEN** that month appears with `totalCents` 0, and with `previousYearCents` 0 when the earlier month is covered and not before `2025-01`

#### Scenario: Series without spreadsheet history

- **WHEN** no spreadsheet receivable is loaded, and ERP receivables of 39815000 cents were issued in October 2026
- **THEN** `coverageStart` is `2026-10-01`, the months from `2025-01` to `2026-09` have `totalCents` `null` and `previousYearCents` `null`, and `2026-10` has `totalCents` 39815000 and `previousYearCents` `null`

#### Scenario: Partial first month of the history

- **WHEN** the earliest loaded spreadsheet receivable was issued on 2026-03-05
- **THEN** `coverageStart` is `2026-03-05`, the months before `2026-03` have `totalCents` `null`, `2026-03` has the sum of its receivables, and `2026-03` has `previousYearCents` `null` because `2025-03` is not covered

#### Scenario: History that starts before the series

- **WHEN** the earliest loaded spreadsheet receivable was issued on 2024-12-31
- **THEN** `coverageStart` is `2025-01-01` and every month of the series is covered

#### Scenario: Month boundaries

- **WHEN** receivables were issued on 2026-03-01, 2026-03-31, 2026-02-28 and 2026-04-01
- **THEN** the 2026-03-01 and 2026-03-31 receivables count in `2026-03` only, the 2026-02-28 receivable in `2026-02` only and the 2026-04-01 receivable in `2026-04` only

#### Scenario: A title in both sources counts once, from the ERP

- **WHEN** title number 51234 of the same customer is in the spreadsheet history issued on 2026-09-30 for 70000 cents and in the ERP copy issued on 2026-10-02 for 72000 cents
- **THEN** `2026-10` includes 72000 cents for that title, and `2026-09` does not include the 70000 cents of the spreadsheet copy

#### Scenario: A number reused for another customer

- **WHEN** title number 5005 is in the spreadsheet history for customer C0001, issued on 2026-09-30 for 60000 cents, and in the ERP copy for customer C0002, issued on 2026-10-01 for 65000 cents
- **THEN** `2026-09` includes the 60000 cents and `2026-10` includes the 65000 cents, because they are two titles

#### Scenario: Receivable without a local customer

- **WHEN** a receivable of either source is issued in a month for a customer code absent from the local customer copy
- **THEN** it is left out of that month's `totalCents`

#### Scenario: Current month follows Recife

- **WHEN** a manager requests the series at 2026-12-01T02:00:00Z (Monday 2026-11-30 23:00 in Recife)
- **THEN** `currentMonth` is `2026-11` and `months` ends at `2026-11`

### Requirement: History pending count

The series response SHALL carry `historyPending`: the number of titles left pending by the latest completed history load, that is the pending lines it recorded for the spreadsheet receivables file `titulos.csv`, chosen as the completed history load with the highest identifier, the same choice as the history load report. Pending lines of the customer and order files SHALL NOT count, because only a pending title lowers the revenue. A completed load without a pending line for `titulos.csv` SHALL answer 0. When no history load has completed, `historyPending` SHALL be `null`.

#### Scenario: Pending titles of the latest completed load

- **WHEN** the latest completed history load recorded 3 pending lines in the customer file, 5 in the order file and 4 in `titulos.csv`, and an older completed load recorded other counts
- **THEN** `historyPending` is 4

#### Scenario: No pending title

- **WHEN** the latest completed history load recorded pending lines only in the customer and order files
- **THEN** `historyPending` is 0

#### Scenario: A later load that did not complete

- **WHEN** a history load started after the latest completed one is still running or failed, with pending titles
- **THEN** `historyPending` still comes from the latest completed load

#### Scenario: No completed load

- **WHEN** no history load has completed
- **THEN** `historyPending` is `null`

### Requirement: Month detail by seller

The month detail response SHALL contain `month`, `totalCents`, `bySeller` and `byCategory`. `totalCents` SHALL be the month's revenue under the series rule. `bySeller` SHALL hold one entry per customer's current seller whose receivables in that month add up to a non-zero amount, with `seller` and `totalCents`, ordered by `totalCents` descending and then by name ascending, and the entries SHALL add up exactly to `totalCents`. An ERP receivable can carry a negative amount, such as a reversal, so a seller's sum can be negative; that entry SHALL be kept, so the detail and the series report the same `totalCents`.

#### Scenario: Sellers add up to the month

- **WHEN** a manager requests `2026-03`, and receivables of customers of two sellers were issued in March 2026
- **THEN** `bySeller` holds each seller's March sum, ordered by amount, and their sum equals `totalCents`

#### Scenario: Revenue follows the current seller

- **WHEN** a spreadsheet receivable of March 2026 belongs to a customer whose current seller in the local copy differs from the seller of its spreadsheet order
- **THEN** the receivable counts for the customer's current seller

#### Scenario: Seller with a negative month

- **WHEN** in 2026-11 the ERP receivables of one seller's customers add up to 1000 cents and those of another seller's customers add up to −200 cents
- **THEN** `bySeller` holds the 1000-cent entry and then the −200-cent entry, `totalCents` is 800, and the series reports 800 cents for 2026-11

#### Scenario: Detail matches the series

- **WHEN** the same month is read in the series and in the detail
- **THEN** both report the same `totalCents`

### Requirement: Month detail by product category

For a month that ends before 2026-10-01, `byCategory` SHALL hold one entry per product category with revenue in that month, with `category` and `totalCents`, ordered by `totalCents` descending and then by name ascending. Each spreadsheet receivable SHALL be split among the categories of the items of its spreadsheet order, in proportion to each category's item total, in whole cents. The cents left by rounding down SHALL go to the category of that receivable with the largest item total, the first by name on a tie, so the receivable's parts add up exactly to its amount. A receivable without items, an item whose product is not in the local product copy, and a receivable whose order items total zero SHALL count under the category `Sem categoria`. The entries of `byCategory` SHALL add up exactly to `totalCents`. Spreadsheet receivables of cancelled orders SHALL keep counting, as in the weekly revenue. For a month from 2026-10 on, `byCategory` SHALL be `null`, because the portal does not copy ERP order items. The seller rows and the category rows of a month before 2026-10 SHALL be read in one transaction with a single snapshot (`REPEATABLE READ`), so a load or a synchronization that commits between the two reads cannot make the breakdowns differ.

#### Scenario: A receivable split among its order's categories

- **WHEN** a March 2026 spreadsheet receivable of 10001 cents belongs to an order whose items total 6000 cents of `Cabos` and 4000 cents of `Disjuntores`
- **THEN** that receivable adds 6001 cents to `Cabos` and 4000 cents to `Disjuntores`

#### Scenario: Rounding cents go to the largest category

- **WHEN** a receivable of 100 cents belongs to an order whose items total 1 cent in each of three categories
- **THEN** each category receives 33 cents and the remaining cent goes to the first of them by name, so the parts add up to 100

#### Scenario: Receivable without category

- **WHEN** one March 2026 spreadsheet receivable has no order items, and another has an item whose product is not in the local product copy
- **THEN** the first counts entirely under `Sem categoria`, and the part of the second matching that item counts under `Sem categoria`

#### Scenario: Categories add up to the month

- **WHEN** a manager requests a month before 2026-10 with receivables of several orders and categories
- **THEN** the sum of `byCategory` equals `totalCents` and the sum of `bySeller`, in cents

#### Scenario: Cancelled spreadsheet order

- **WHEN** a March 2026 spreadsheet receivable belongs to an order marked as cancelled in the spreadsheet history
- **THEN** it still counts in `totalCents`, in `bySeller` and in `byCategory`

#### Scenario: A receivable committed during the detail

- **WHEN** a March 2026 spreadsheet receivable commits after the seller rows of `2026-03` are read and before its category rows are read
- **THEN** neither `bySeller` nor `byCategory` includes it, and both add up to the same `totalCents`

#### Scenario: Month of the ERP period

- **WHEN** a manager requests `2026-10` or a later covered month
- **THEN** `byCategory` is `null` and `totalCents` and `bySeller` are filled

### Requirement: Chosen month

The month detail route SHALL take `month` as `YYYY-MM` with a month from `01` to `12`. A malformed month SHALL answer 400 with validation Problem Details. A well-formed month before `2025-01`, after the current month in Recife, or whose last day is before `coverageStart` (the series rule) SHALL answer 400 with Problem Details carrying `reason: "not_covered"`, and its `detail` SHALL name the first covered month. The month that holds `coverageStart` SHALL be answered with the revenue of its covered days. The current month SHALL be answered with the revenue issued so far.

#### Scenario: Malformed month

- **WHEN** a manager requests the month `2026-13`, `2026-3` or `março`
- **THEN** the server responds 400 with validation Problem Details and no revenue figures

#### Scenario: Month before the series

- **WHEN** a manager requests the month `2024-12`
- **THEN** the server responds 400 with `reason: "not_covered"`

#### Scenario: Future month

- **WHEN** a manager requests `2027-01` on 2026-12-06 in Recife
- **THEN** the server responds 400 with `reason: "not_covered"`

#### Scenario: Month before the loaded history

- **WHEN** no spreadsheet receivable is loaded and a manager requests `2026-03`
- **THEN** the server responds 400 with `reason: "not_covered"`, a `detail` that names `2026-10`, and no revenue figures

#### Scenario: First covered month

- **WHEN** the earliest loaded spreadsheet receivable was issued on 2026-03-05 and a manager requests `2026-03`
- **THEN** the server responds 200 with the detail of the receivables issued from 2026-03-05

#### Scenario: First and current months

- **WHEN** the spreadsheet history is loaded from 2025-01-06 and a manager requests `2025-01`, or `2026-12` on 2026-12-06 in Recife
- **THEN** the server responds 200 with that month's detail

### Requirement: Monthly revenue errors and published contract

Both monthly routes SHALL only read data. Every error SHALL use Problem Details without internal details, and a database failure SHALL produce a 500 Problem Details response. A response body that does not match its published schema SHALL NOT be sent; the server SHALL answer a generic 500 Problem Details instead. A breakdown sum beyond 2^53 − 1 cents, the largest integer a JSON number carries exactly, SHALL produce a generic 500 Problem Details response rather than an inexact figure. Request logs of both routes SHALL NOT contain financial figures, seller names, category names or session tokens. The published OpenAPI document SHALL describe both operations, the `month` path parameter, the 200 bodies, what `coverageStart` means and why `totalCents` of a series month and `byCategory` can be `null`, and the 400, 401, 403 and 500 responses as the server applies them.

#### Scenario: Database unavailable

- **WHEN** the database fails while either monthly route is reading
- **THEN** the server responds 500 with a generic Problem Details body that contains no SQL, stack trace or financial figure

#### Scenario: Response outside the contract

- **WHEN** either monthly route computes a body that does not match its published schema, such as a non-integer amount
- **THEN** the server responds 500 with a generic Problem Details body and does not send the computed figures

#### Scenario: Sum beyond the exact integer range

- **WHEN** the categories of a month add up to more than 2^53 − 1 cents
- **THEN** the server responds 500 with a generic Problem Details body and does not send an inexact figure

#### Scenario: Breakdowns that do not add up

- **WHEN** the month detail computes category entries whose sum differs from the sum of its seller entries, which the single snapshot of both reads should prevent
- **THEN** the server responds 500 with a generic Problem Details body and does not send the figures

#### Scenario: Request log without business data

- **WHEN** a manager requests the series and the detail of `2026-03`, both answering with figures, seller names and categories
- **THEN** the request log entries carry the method, the path and the status, and contain neither the figures, the seller or category names, nor the session token

#### Scenario: Published contract

- **WHEN** a client reads `/openapi.json`
- **THEN** it finds `GET /api/v1/sales-dashboard/monthly-revenue` and `GET /api/v1/sales-dashboard/monthly-revenue/{month}`, each with its 200 body schema and Problem Details for 400 where it applies, 401, 403 and 500, and the detail body explains that `byCategory` is `null` for months from 2026-10
