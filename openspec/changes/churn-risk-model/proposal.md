## Why

DistriLux needs time to act before a buyer reaches 90 days without a billed order. S2-12 tests whether purchase and receivable history can provide a useful early warning and establishes the score handoff for F27.

## What Changes

- Build historical customer features and churn labels from verified order and receivable inputs. Reconcile billing dates using eligible titles linked by order number and customer code.
- Treat both `Ativo` and `ok` as active in the current customer workbook.
- Train a candidate model using earlier data and report exact early-warning recall and baseline recall on the same held-out event cohort.
- Produce an aggregate report and, when supported by the evidence, a private CSV with a risk band, a Portuguese explanation, and a calculation date for each confirmed active buyer.
- Record any limits on billing-date evidence, active-customer coverage, and the longer inactivity window for construction companies.
- S3-01: rank a weekly high band of K customers, add signals relative to each customer's rhythm, compare with the days rule at the same K over rolling windows, read the clean S2-10 generation, and accept the model on a synthetic history before the real comparison.

## Capabilities

### New Capabilities

- `customer-churn-risk`: Offline churn model training, temporal evaluation, and scoring for confirmed active buyers.

### Modified Capabilities

None.

## Impact

- Business: Earlier customer follow-up, with the warning lead time and recall measured explicitly.
- Code and dependencies: Offline Python scripts and tests under `analysis/` with pinned model dependencies.
- Security and observability: Source files, trained models, and customer-level scores stay in ignored storage. Reports and logs use aggregate figures.
- API and database: No API, schema migrations, scheduled processing, or user interface changes.
- Documentation: Analysis usage, validation report, and change summary.
