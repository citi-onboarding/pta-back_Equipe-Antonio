# Customer churn risk model

## Result

Billing dates come from eligible title issues matched by order number
and customer code. Matched installments must agree on an issue date zero
to 3 days after the order date. Unmatched and ambiguous orders are
excluded from this evaluation.
**Formal RN-18 validation and the 70% target are non-evaluable.**
Known gaps remain in the billed-order history.
Missing orders can change which customers reach 90 days of inactivity.
This run did not publish a model or scores.

## Held-out early warning

- Order coverage used: 2025-01-02 through 2026-09-28.
- Last allowed training snapshot: 2025-12-21.
- Held-out warning and event window: 2026-03-22 through 2026-09-28.
- Warning snapshots are weekly. Training labels use a 90-day horizon. The label
  horizon ends strictly before final validation begins.

An event is one observed inactivity spell reaching 90 days after a billed
order. Both methods use the same event cohort, including spells with no
eligible warning snapshot. A single event moves the measured recall by 7.1 percentage points in this cohort.

| Method             | Lead time                    | Events detected |  Recall |
| ------------------ | ---------------------------- | --------------: | ------: |
| Model, high band   | At least 30 days             |           10/14 | 71.429% |
| Strict 60-day rule | At least 30 days             |            0/14 |  0.000% |
| Strict 60-day rule | Any warning before the event |           13/14 | 92.857% |

**Exploratory 70% recall verdict: PASS.** The verdict uses the exact event counts.
The candidate exceeded the baseline at the matched 30-day lead.

The strict 60-day rule requires more than 60 days since the last order. With
whole-day dates it cannot meet a lead of 30 days for a 90-day event. The
shorter-lead row describes a separate operating condition.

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
120-day inactivity threshold for verified construction companies.

Non-evaluable. The current customer workbook does not establish historical segments.

## Source coverage and privacy

- Current customer status and segment are excluded from historical features.
- Customer statuses Ativo and ok are equivalent. Blocked, inactive, unknown,
  and conflicting records are excluded from scoring.
- Receivable features use payment dates and become unavailable after
  2026-11-05. Historical coverage depends
  on titles retained in the extract.
- Order lines with unresolved buyers or inconsistent billing dates can reduce
  cohort coverage. Revenue is unavailable for windows containing an order
  with invalid line amounts.

Exploratory cutoff: 2026-09-28. The source counts below describe
the full loaded files, including orders after that cutoff.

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
