# Customer churn risk model

## Result

**Formal RN-18 validation and the 70% target are non-evaluable.** The order
workbook records an order date and the status in the extract. It does not
establish the billing date or when the billed status became available.
Any metrics below use the order date as an exploratory proxy and may be
affected by timing leakage. This run did not publish a model or scores.

## Held-out early warning

- Order coverage used: 2025-01-02 through 2026-09-30.
- Last allowed training snapshot: 2025-12-23.
- Held-out warning and event window: 2026-03-24 through 2026-09-30.
- Warning snapshots are weekly. Training labels use a 90-day horizon. The label
  horizon ends strictly before final validation begins.

An event is one observed inactivity spell reaching 90 days after a billed
order. Both methods use the same event cohort, including spells with no
eligible warning snapshot. A single event moves the measured recall by 6.7 percentage points in this cohort.

| Method             | Lead time                    | Events detected |   Recall |
| ------------------ | ---------------------------- | --------------: | -------: |
| Model, high band   | At least 30 days             |           11/15 |  73.333% |
| Strict 60-day rule | At least 30 days             |            0/15 |   0.000% |
| Strict 60-day rule | Any warning before the event |           15/15 | 100.000% |

**Exploratory 70% recall verdict: PASS.** The verdict uses the exact event counts.
The candidate exceeded the baseline at the matched 30-day lead.

The strict 60-day rule requires more than 60 days since the last order. With
whole-day dates it cannot meet a lead of 30 days for a 90-day event. The
shorter-lead row describes a separate operating condition.

## Model selection

Logistic regression was fitted through 2025-07-10 (2924 snapshots). Internal selection started 2025-10-09 (1238 snapshots).
Preprocessing was fitted only on the earlier slice. The high threshold
maximizes precision on the later internal snapshot slice among thresholds
meeting 70% snapshot recall there. The medium threshold is the median
score below the high cutoff, or half the high cutoff when no scores are lower.
Frozen cutoffs were 0.0934731548344 for medium and 0.272484882726 for high.
The model scores are uncalibrated. Internal snapshot recall is distinct
from final event recall at a 30-day lead.

## Construction-company sensitivity

The standard target remains 90 days. The sensitivity comparison uses a
120-day inactivity threshold for verified construction companies.

Non-evaluable. The current customer workbook does not establish historical segments.

## Source coverage and privacy

- Current customer status and segment are excluded from historical features.
- Undocumented active statuses and conflicting codes are excluded from scoring.
- Receivable features use payment dates and become unavailable after
  2026-11-05. Historical coverage depends
  on titles retained in the extract.
- Order lines with unresolved buyers or inconsistent billing dates can reduce
  cohort coverage. Revenue is unavailable for windows containing an order
  with invalid line amounts.

### Orders

- Billed order lines: 14779
- Cancelled order lines: 580
- Conflicting billed orders: 380
- Invalid order amount lines: 0
- Invalid order lines: 0
- Mapped name only order lines: 0
- Unknown order status lines: 0
- Unmapped order lines: 411
- Usable billed orders: 4244

### Receivables

- Conflicting title groups: 9
- Contradictory title status rows: 358
- Duplicate title rows: 38
- Invalid title rows: 35
- Reversal title groups: 6
- Usable titles: 8210

### Customers

- Confirmed active codes: 99
- Confirmed inactive codes: 3
- Conflicting customer codes: 1
- Invalid customer rows: 8
- Unknown status customer codes: 17

To confirm acceptance, obtain dated billing history or verify both the
date semantics and historical status availability, including the observed
coverage end. Resolve order-identity conflicts before treating the held-out
cohort as complete, then rerun the validation.
