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

The response SHALL contain `week` and `previousWeek` (each with `start` and `end` dates as `YYYY-MM-DD`), `totalCents`, `previousTotalCents`, `bySeller` and `byState`. Each total SHALL be the integer sum of `amountCents` of every receivable whose issue date falls from Monday to Sunday of that week, counting each receivable once, whatever its payment state. A receivable SHALL be attributed to its customer's current seller and to its customer's state. Receivables whose customer is not in the local customer copy SHALL be left out of every figure, so each total equals the sum of its breakdown entries. `bySeller` and `byState` SHALL contain one entry for every seller or state with revenue in either week, with zero in the week without revenue, ordered by `totalCents` descending and then by name ascending.

#### Scenario: Totals and breakdowns of the default week

- **WHEN** a manager requests the weekly revenue on Monday 2026-11-30 in Recife, and receivables of customers from two sellers and two states were issued in the weeks of 2026-11-23 and 2026-11-16
- **THEN** `totalCents` and `previousTotalCents` equal the sums of the receivables issued in each week, and each `bySeller` and `byState` entry carries that seller's or state's sums for both weeks

#### Scenario: Week boundaries

- **WHEN** receivables were issued on Monday 2026-11-23, on Sunday 2026-11-29, on Sunday 2026-11-22 and on Monday 2026-11-30, and the week of 2026-11-23 is requested
- **THEN** the Monday 2026-11-23 and Sunday 2026-11-29 receivables count in `totalCents`, the Sunday 2026-11-22 receivable counts in `previousTotalCents`, and the Monday 2026-11-30 receivable counts in neither

#### Scenario: Each receivable counts once

- **WHEN** one customer has two distinct receivables issued in the same week, one paid and one unpaid
- **THEN** both amounts are added once each to that week's total and to that customer's seller and state entries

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

- **WHEN** a receivable issued in the requested week references a customer code that is not in the local customer copy
- **THEN** its amount is not in `totalCents`, in `bySeller` or in `byState`, and `totalCents` equals the sum of `bySeller` totals and the sum of `byState` totals

#### Scenario: Week without receivables

- **WHEN** no receivable was issued in the requested week or in its previous week
- **THEN** `totalCents` and `previousTotalCents` are 0 and `bySeller` and `byState` are empty lists

### Requirement: Chosen week

The client SHALL be able to choose a week with the optional `weekStart` query parameter, a `YYYY-MM-DD` calendar date that is a Monday of a closed week. The server SHALL reject with 400 Problem Details a malformed or non-existent date, a day other than Monday, a week that is not yet closed, a repeated parameter, and a week whose start or whose previous week's start falls before 2026-10-01, the first day of ERP receivables. The earliest accepted `weekStart` is `2026-10-12`. When the server refuses a well-formed Monday because its week is not yet closed or is not covered by the ERP, the Problem Details SHALL carry a `reason` member, `open` or `not_covered`, so that a client never needs to read the `detail` text.

#### Scenario: Another closed week

- **WHEN** a finance user requests the weekly revenue with `weekStart=2026-11-09` on 2026-11-30 in Recife
- **THEN** the response reports `week` from `2026-11-09` to `2026-11-15` and `previousWeek` from `2026-11-02` to `2026-11-08`, with the sums of those weeks

#### Scenario: Earliest covered week

- **WHEN** a manager requests the weekly revenue with `weekStart=2026-10-12`
- **THEN** the server responds 200 with `previousWeek` from `2026-10-05` to `2026-10-11`

#### Scenario: Week not fully covered by the ERP

- **WHEN** a manager requests the weekly revenue with `weekStart=2026-10-05` or `weekStart=2026-09-28`
- **THEN** the server responds 400 with Problem Details whose `reason` is `not_covered` and whose detail explains that the revenue is available only for weeks from 2026-10-12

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
