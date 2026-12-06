## MODIFIED Requirements

### Requirement: Weekly revenue of a closed week

The response SHALL contain `week` and `previousWeek` (each with `start` and `end` dates as `YYYY-MM-DD`), `totalCents`, `previousTotalCents`, `bySeller` and `byState`. Each total SHALL be the integer sum of `amountCents` of every receivable whose issue date falls from Monday to Sunday of that week, counting each receivable once, whatever its payment state. Receivables issued before 2026-10-01 SHALL come from the loaded spreadsheet history, and receivables issued on or after 2026-10-01 SHALL come from the ERP copy (RN-17). A title SHALL be counted at most once: when the ERP copy holds a title issued on or after 2026-10-01, a spreadsheet receivable with the same number and the same customer code SHALL NOT be added, and a spreadsheet receivable whose number the ERP holds for another customer SHALL be added. Every receivable SHALL be attributed to its customer's state and, whichever source it comes from, to the seller of its issue date. Order a customer's recorded transfers by their ERP change timestamp, then detection timestamp, then transfer ID, all ascending. The seller SHALL be the new seller of the last such transfer whose Recife civil day (UTC-03:00) is on or before the issue date. If the title precedes the first recorded transfer, the seller SHALL be the previous seller of that first transfer. If there are no recorded transfers, the current seller SHALL apply. Receivables whose customer is not in the local customer copy SHALL be left out of every figure, so each total equals the sum of its breakdown entries. `bySeller` and `byState` SHALL contain one entry for every seller or state with revenue in either week, with zero in the week without revenue, ordered by `totalCents` descending and then by name ascending.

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

- **WHEN** a spreadsheet receivable issued on 2026-09-22 belongs to a customer with no recorded transfer whose current seller code is `Carla Menezes`, and the week of 2026-09-21 is requested
- **THEN** its amount appears under the `bySeller` entry `Carla Menezes` and under that customer's current state

#### Scenario: Revenue follows the current seller

- **WHEN** a customer with no recorded transfer has current seller code `Carla Menezes` and has an ERP receivable issued in the requested week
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

#### Scenario: Recife civil day determines the seller on the boundary (T04)

- **WHEN** an ERP transfer is dated 2026-11-20 at 02:59:59 UTC for one customer and at 03:00:00 UTC for another
- **THEN** a November 19 title belongs to the new seller for the first customer and the former seller for the second, and the second customer's November 20 title belongs to the new seller, including when the system runs in a non-UTC zone

#### Scenario: Transfers with the same ERP timestamp have a deterministic order (T05)

- **WHEN** multiple transfers for one customer share the same ERP timestamp
- **THEN** attribution on the transfer day follows the last transfer ordered by detection time and then by transfer ID, and titles before that day follow the seller before the first transfer in that order

#### Scenario: A transfer changes the seller split and leaves totals intact (T09, T11)

- **GIVEN** Surubim titles of 800000 cents on 2026-11-17 and 300000 cents on 2026-11-21, plus earlier titles in the preceding week
- **WHEN** the manager requests the week of November 16 before and after recording a transfer from Juliana to Patrícia on November 20, using the same session
- **THEN** the second answer credits Juliana with 800000 cents and the previous week's titles, and Patrícia with 300000 cents
- **AND** both answers have the same weekly and previous totals and state breakdown, and recording two transfers for the same customer still counts each title once

#### Scenario: Spreadsheet and ERP titles follow the seller at issue across 2026-10-01

- **WHEN** a spreadsheet title issued on 2026-09-30 and an ERP title issued on 2026-10-01 both predate the customer's first recorded transfer, on 2026-10-05, another customer without a recorded transfer has a spreadsheet title, and the week of 2026-09-28 is requested
- **THEN** both titles of the first customer count for the previous seller of that transfer, and the title of the other customer counts for its current seller

#### Scenario: The same title has the same seller in the week and in the month

- **WHEN** Surubim moves from Juliana to Patrícia on 2026-11-20, and its ERP titles of 800000 cents issued on 2026-11-17 and 300000 cents issued on 2026-11-21 are read in the week of 2026-11-16 and in the month detail of `2026-11`
- **THEN** both credit Juliana with 800000 cents and Patrícia with 300000 cents

#### Scenario: Weekly revenue documentation states the seller at issue

- **WHEN** a client reads the weekly revenue description in OpenAPI
- **THEN** it documents the seller at issue for every title, from the spreadsheet history or the ERP copy, and the current seller for a customer without a recorded transfer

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

#### Scenario: Historical access does not add a customer to the overdue list (T12)

- **WHEN** Juliana requests the overdue-customers list after Surubim transfers to Patrícia
- **THEN** the list contains no overdue balance or title from Surubim

### Requirement: Month detail by seller

The month detail response SHALL contain `month`, `totalCents`, `bySeller` and `byCategory`. `totalCents` SHALL be the month's revenue under the series rule. Each receivable of the month SHALL count for the seller of its issue date under the weekly revenue rule, whichever source it comes from: the recorded transfers of its customer decide, and the customer's current seller applies when there is no recorded transfer. `bySeller` SHALL hold one entry per seller whose receivables in that month add up to a non-zero amount, with `seller` and `totalCents`, ordered by `totalCents` descending and then by name ascending, and the entries SHALL add up exactly to `totalCents`. An ERP receivable can carry a negative amount, such as a reversal, so a seller's sum can be negative; that entry SHALL be kept, so the detail and the series report the same `totalCents`.

#### Scenario: Sellers add up to the month

- **WHEN** a manager requests `2026-03`, and receivables of customers of two sellers were issued in March 2026
- **THEN** `bySeller` holds each seller's March sum, ordered by amount, and their sum equals `totalCents`

#### Scenario: Revenue follows the current seller

- **WHEN** a spreadsheet receivable of March 2026 belongs to a customer with no recorded transfer whose current seller in the local copy differs from the seller of its spreadsheet order
- **THEN** the receivable counts for the customer's current seller

#### Scenario: Seller with a negative month

- **WHEN** in 2026-11 the ERP receivables of one seller's customers add up to 1000 cents and those of another seller's customers add up to −200 cents
- **THEN** `bySeller` holds the 1000-cent entry and then the −200-cent entry, `totalCents` is 800, and the series reports 800 cents for 2026-11

#### Scenario: Detail matches the series

- **WHEN** the same month is read in the series and in the detail
- **THEN** both report the same `totalCents`

#### Scenario: A transfer splits the month by the seller at issue

- **WHEN** Surubim moves from Juliana to Patrícia on 2026-11-20, with ERP receivables of 800000 cents issued on 2026-11-17 and 300000 cents issued on 2026-11-21, and a customer whose first recorded transfer is in April 2026 has spreadsheet receivables in March 2026
- **THEN** the `2026-11` detail credits Juliana with 800000 cents and Patrícia with 300000 cents, the March receivables count for the seller before that first transfer, and `totalCents`, the series and `byCategory` are the same as without the transfers

## ADDED Requirements

### Requirement: Weekly revenue response time

The weekly revenue request SHALL answer within 2000 milliseconds with 150 customers, 600 receivables and recorded transfers for a third of the customers.

#### Scenario: Weekly revenue on the seeded portfolio (T14)

- **WHEN** a manager requests weekly revenue with 150 customers, 600 receivables and recorded transfers for 50 customers
- **THEN** the request answers 200 within 2000 milliseconds
