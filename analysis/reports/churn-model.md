# Customer churn risk model

## Result

Result: tie at the same weekly list size. The model warned 16 lost customers at least 30 days ahead against 17 for the days rule,
below the margin fixed before the run, so the S3-02 list uses the days rule.

K = 10 customers per week (one list for the company)
is a provisional example until the client confirms the list size (expected on
Monday, 2026-12-07). The comparison changes with K.

Billing dates come from eligible title issues matched by order number
and customer code. Matched installments must agree on an issue date zero
to 3 days after the order date. Unmatched and ambiguous orders are
excluded from this evaluation.
**Formal RN-18 validation and the 70% target are non-evaluable.**
Known gaps remain in the billed-order history.
Missing orders can change which customers reach 90 days of inactivity.
This run did not publish a model or scores.

- Order coverage used: 2025-01-02 through 2026-09-30.
- Warning snapshots are weekly. Training labels use a 90-day horizon.
- Held-out warning and event window: 2026-01-01 through 2026-09-30.

## Same weekly list size

Each week, the model's 10 highest scores and the 10 customers longest
without a billed order (ties by customer code) are flagged; the strict 60-day rule
flags every customer above 60 days. Customers already 90 or more days without an
order are lost and stay out of the lists. An event is an inactivity spell reaching
90 days. A lost customer counts as warned when the method flagged them inside that
spell at least 30 days before the event. A flag is correct when the spell reached
90 days; only weeks whose 90-day outcome is observed count. The windows overlap:
in the totals each event is counted once, in the earliest window whose cohort
includes it, and each week once.

| Method                                 | Lost warned 30+ days ahead | Events | Median lead of first warning |  Correct flags | Alerts per week |
| -------------------------------------- | -------------------------: | -----: | ---------------------------: | -------------: | --------------: |
| Model, top K                           |                         16 |     17 |                      48 days | 95/260 (36.5%) |            10.0 |
| Days without order, top K              |                         17 |     17 |                      45 days | 83/260 (31.9%) |            10.0 |
| Strict 60-day rule (more than 60 days) |                          0 |     17 |                      27 days |  52/94 (55.3%) |             3.4 |

Margin fixed before the run: the model wins when it warns at least 3 more lost
customers than the days rule over all windows and does not lose in more than half
of the windows. Below that the result is a tie, and the S3-02 list uses the days rule.

Exploratory 70% recall check: reached. Model recall at a 30-day lead: 16/17 (94.1%); the check uses exact counts.

## Windows

| Window from | Training snapshots through | Training snapshots (positive) | Test weeks | Events | Model | Days rule | Strict 60-day |
| ----------- | -------------------------- | ----------------------------: | ---------: | -----: | ----: | --------: | ------------: |
| 2026-01-01  | 2025-10-02                 |                    3560 (199) |         12 |      7 |     6 |         7 |             0 |
| 2026-02-01  | 2025-11-02                 |                    3934 (215) |         13 |      7 |     6 |         7 |             0 |
| 2026-03-01  | 2025-11-30                 |                    4304 (225) |         13 |      7 |     7 |         7 |             0 |
| 2026-04-01  | 2025-12-31                 |                    4765 (246) |         13 |      6 |     6 |         6 |             0 |
| 2026-05-01  | 2026-01-30                 |                    5134 (272) |         13 |      5 |     3 |         3 |             0 |
| 2026-06-01  | 2026-03-02                 |                    5506 (304) |         13 |      5 |     5 |         5 |             0 |

Each window trains a logistic regression on weekly snapshots whose 90-day label
horizon ends before the window starts, and tests the 90 days from its start.
Event counts per window include the events shared with the neighbouring windows.

The strict 60-day rule requires more than 60 days since the last order. With
whole-day dates it cannot meet a lead of 30 days for a 90-day event: it warns
29 days before the event at most. The task card's example of 55% for that rule
at a 30-day lead is therefore impossible with events on day 90.

## Construction-company sensitivity

The standard target remains 90 days. The sensitivity comparison uses a
120-day inactivity threshold for construction companies.

Non-evaluable. The history source records no customer segment.

## Source coverage and privacy

- Current customer status and segment are excluded from historical features.
- Customer statuses Ativo and ok are equivalent. Blocked, inactive, unknown,
  and conflicting records are excluded from scoring.
- Active customers already lost (90 or more days without a billed order at the cutoff): 11
  They meet the RN-18 churn definition already, so the lists leave them out.
- Customers left out of the evaluation (pending S2-10 history): 20
  A billed order without an eligible title dated at least three days before the
  cutoff, or a title whose order is absent, can hide a purchase and make the
  customer look inactive. Pending order lines in the issue list do not name a
  customer, so the gate cannot cover them; they are counted below.
- Receivable features use payment dates and become unavailable after
  2026-11-05, the latest issue or payment
  date in the title data. Historical coverage depends on titles retained in the extract.
- Order lines with unresolved buyers or inconsistent billing dates can reduce
  cohort coverage. Revenue is unavailable for windows containing an order
  with invalid line amounts.

### Orders

- Ambiguous billing orders: 0
- Cancelled orders: 174
- Generation orders: 4813
- Orders without items: 0
- Out of range billing orders: 0
- Pending customer lines: 3
- Pending order lines: 48
- Pending receivable lines: 65
- Reconciled billing orders: 4604
- Titles without order: 3
- Unmatched billing orders: 35

### Receivables

- Usable titles: 7915

### Customers

- Erp customers: 120

To confirm acceptance, verify the historical billing source and the
observation cutoff. Resolve missing or conflicting orders that affect
held-out coverage, then rerun the validation.
