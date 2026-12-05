# Customer churn risk model

## Result

At the same number of flagged customers a 12-day rule matched the
model on every measure; the model adds no value over that rule in this window.
The hypothesis that the model beats the simple rule is not confirmed.

Billing dates come from eligible title issues matched by order number
and customer code. Matched installments must agree on an issue date zero
to 3 days after the order date. Unmatched and ambiguous orders are
excluded from this evaluation.
**Formal RN-18 validation and the 70% target are non-evaluable.**
Known gaps remain in the billed-order history.
Missing orders can change which customers reach 90 days of inactivity.
This run did not publish a model or scores.

## Held-out early warning

- Order coverage used: 2025-01-02 through 2026-09-30.
- Last allowed training snapshot: 2025-12-23.
- Held-out warning and event window: 2026-03-24 through 2026-09-30.
- Warning snapshots are weekly. Training labels use a 90-day horizon. The label
  horizon ends strictly before final validation begins.

An event is one observed inactivity spell reaching 90 days after a billed
order. Both methods use the same event cohort, including spells with no
eligible warning snapshot. A single event moves the measured recall by 7.7 percentage points in this cohort.

| Method                                                           | Lead time                    | Events detected |   Recall |
| ---------------------------------------------------------------- | ---------------------------- | --------------: | -------: |
| Model, high band                                                 | At least 30 days             |           10/13 |  76.923% |
| Strict 60-day rule                                               | At least 30 days             |            0/13 |   0.000% |
| Strict 60-day rule                                               | Any warning before the event |           13/13 | 100.000% |
| Rule with the same number of flagged customers (12 days or more) | At least 30 days             |           10/13 |  76.923% |
| Rule with the same number of flagged customers (12 days or more) | Any warning before the event |           13/13 | 100.000% |

Exploratory 70% recall check: reached, but only by flagging almost every eligible customer (112 of 113). The check uses the exact event counts.
Recall alone does not show that the model is better than the rule: a lower
cutoff flags more customers and raises recall. The table below compares
both methods at the same number of flagged customers.

The strict 60-day rule requires more than 60 days since the last order. With
whole-day dates it cannot meet a lead of 30 days for a 90-day event: it warns
29 days before the event at most. The task card's example of 55% for that rule
at a 30-day lead is therefore impossible with events on day 90. The
shorter-lead row describes a separate operating condition.

## Flagged customers, alerts, and precision

Alerts count only on weekly held-out snapshots with fewer than 90 days since
the last billed order; a customer at 90 days is already lost. Precision counts
only snapshots on or before 2026-07-02, whose 90-day outcome is
observed. A customer counts once. A flagged customer is correct when an alert
was followed by 90 days without a billed order. The lead of a correct alert
runs from the first alert of that spell to the event. The paired rule uses
the day threshold whose flagged-customer count is closest to the model's; on a
tie, the lowest such threshold, which warns earliest and favors the rule.

Customers with an eligible snapshot: 113, over 15 weekly snapshots. Alerts are customer-weeks on the list.

| Method                                                           | Customers flagged | Alerts | Correct (precision) | Median lead of correct alerts |
| ---------------------------------------------------------------- | ----------------: | -----: | ------------------: | ----------------------------: |
| Model, high band                                                 |               112 |   1407 |    13/112 (11.607%) |                       71 days |
| Strict 60-day rule (more than 60 days)                           |                25 |     59 |      9/25 (36.000%) |                       24 days |
| Rule with the same number of flagged customers (12 days or more) |               112 |    820 |    13/112 (11.607%) |                       71 days |

At the same number of flagged customers the model flagged 112 customers and the 12-day rule 112. Of those, 13 and 13 went 90 days without a billed order, so the model's precision was equal to the rule's. The median lead of the correct alerts was 71 days for the model and 71 days for the rule. The rule reached this result with about 42% fewer weekly alerts (820 against 1,407).

## Model selection

Logistic regression was fitted through 2025-07-10 (2912 snapshots). Internal selection started 2025-10-09 (1240 snapshots).
Preprocessing was fitted only on the earlier slice. The high threshold
maximizes precision on the later internal snapshot slice among thresholds
meeting 70% snapshot recall there. The medium threshold is the median
score below the high cutoff, or half the high cutoff when no scores are lower.
Frozen cutoffs were 0.122521787819 for medium and 0.403921392578 for high.
The model scores are uncalibrated. Internal snapshot recall is distinct
from final event recall at a 30-day lead.

## Construction-company sensitivity

The standard target remains 90 days. The sensitivity comparison uses a
120-day inactivity threshold for construction companies.

The workbook does not record when a segment was assigned, so the current segment is used as an approximation. Construction buyers: 41. Over the whole history, counting the spells whose 120-day point falls by 2026-09-30, 7 inactivity spells (7 buyers) reached 90 days and 6 spells (6 buyers) reached 120 days. 1 spell ended with a new billed order between day 91 and day 120.

## Source coverage and privacy

- Current customer status and segment are excluded from historical features.
- Customer statuses Ativo and ok are equivalent. Blocked, inactive, unknown,
  and conflicting records are excluded from scoring.
- Active customers already lost (90 or more days without a billed order at the cutoff): 8
  They meet the RN-18 churn definition already, so scoring leaves them out of the risk list.
- Receivable features use payment dates and become unavailable after
  2026-11-05, the latest issue or payment
  date in the title file. Historical coverage depends on titles retained in the extract.
- Order lines with unresolved buyers or inconsistent billing dates can reduce
  cohort coverage. Revenue is unavailable for windows containing an order
  with invalid line amounts.
- Optional customer-mapping.csv, outside the delivered spreadsheets: not present in this run.
  The mapped name-only line count below shows its effect.
- The ambiguous billing orders below include orders whose titles were reversed
  or conflicting anywhere in the extract. Excluding them uses information that
  may postdate a warning snapshot, so those exclusions are not point-in-time.

### Orders

- Ambiguous billing orders: 15
- Billed order lines: 14779
- Cancelled order lines: 580
- Conflicting billed orders: 8
- Invalid order amount lines: 0
- Invalid order lines: 0
- Mapped name only order lines: 0
- Out of range billing orders: 0
- Reconciled billing orders: 4574
- Recovered billed orders: 372
- Recovered name only order lines: 387
- Unknown order status lines: 0
- Unmapped order lines: 24
- Unmatched billing orders: 27
- Usable billed orders: 4616

### Receivables

- Conflicting title groups: 9
- Contradictory title status rows: 358
- Duplicate title rows: 38
- Invalid title rows: 35
- Reversal title groups: 6
- Usable titles: 8210

### Customers

- Blocked customer codes: 10
- Confirmed active codes: 107
- Confirmed inactive codes: 3
- Conflicting customer codes: 0
- Invalid customer rows: 8
- Unknown status customer codes: 0

To confirm acceptance, verify the historical billing source and the
observation cutoff. Resolve missing or conflicting orders that affect
held-out coverage, then rerun the validation.
