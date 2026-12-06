---
change_id: churn-risk-model
date: 2026-12-02
status: in-progress
owners: [data]
tags: [s2-12, churn, analytics]
related_adrs: [ADR-0020]
openspec_change: openspec/changes/churn-risk-model/
---

# S2-12 customer churn risk

## Objective

Measure whether historical purchase and receivable evidence can warn about
90-day customer inactivity at least 30 days before the event.

## Change made

The offline Python pipeline builds weekly point-in-time features, fits an
interpretable logistic regression, freezes the model and risk-band cutoffs
before final validation, and writes an aggregate report. Verified training can
also produce a private model and enable the four-field score handoff.

## Resulting behavior

- The standard churn event follows 90 days without a billed order. Negative
  labels require observable follow-up, and training labels end strictly before
  held-out validation starts.
- Billing dates can be derived from eligible titles linked by order number and
  customer code. A matching issue date must be consistent and occur within zero
  to three days of the order. The model retains the validated order amount as a
  purchase-value feature.
- Full legal names, matching direct customer codes on the same order, and
  consistent title totals corroborated 372 previously excluded orders,
  including both reviewed purchases. The title-based history reconciled 4,574
  orders overall.
- The full title-based window ends on September 30, the last reconciled
  billing date. In it the model's high band flagged 10 of 13 events (76.923%)
  with at least 30 days of lead. Through September 28 it flagged 10 of 14
  (71.429%). These results are exploratory.
- With events on day 90 the strict 60-day rule cannot warn 30 days ahead, so
  recall alone does not show that the model is better than the rule. At the
  same number of flagged customers it is not: the high band flagged 112 of the 113 customers
  with an eligible snapshot, and 13 of them (11.607%) went 90 days without a
  billed order, with a median lead of 71 days. A rule of 12 days or more without
  a billed order flagged the same 112 customers, with the same 13 correct, the
  same 71-day median lead, and the same 10 of 13 events at a 30-day lead. It
  got there with about 42% fewer weekly alerts (820 against the model's 1,407).
  The hypothesis that the model beats the simple rule is not confirmed. The strict 60-day rule flagged
  25 customers, 9 correct (36.000%), with a median lead of 24 days. The task
  card's example of 55% for the 60-day rule at a 30-day lead is impossible with
  events on day 90. How to compare the model with today's rule goes to the
  client (Fernanda).
- Active customers already 90 or more days without a billed order at the
  cutoff (8 in the full window) meet the RN-18 churn definition already. The
  report counts them, and scoring leaves them out of the risk list.
- The 120-day construction-company comparison uses the current segment as a
  stated approximation, over the whole history: 41 construction buyers, with 7
  inactivity spells reaching 90 days and 6 reaching 120 days among the spells
  whose 120-day point is observed. One spell ended with a new order between
  day 91 and day 120.
- The main reason states only a fact that points to risk (a drop in spend or
  in orders, no order in a window, overdue titles) or the days since the last
  billed order.
- A verified run requires the title-issue billing source. Formal RN-18
  validation and real scores depend on verified billing-history completeness
  through the observation cutoff. The customer workbook statuses `Ativo` and
  `ok` both qualify as active. The workbook contains 107 active, 10 blocked,
  and 3 inactive customer codes.

## Impact

- S2-12 closes as exploratory (decisions D75 and D76). With frozen
  spreadsheets the real list never becomes current: scoring requires the
  scoring date to equal the model cutoff, and the cutoff cannot pass the title
  file coverage (2026-11-05), so the RN-20 calculation date would always lag
  by more than a month. Sprint 3 will build the verified run and the real list
  for F27 from the S2-10 history tables and the ERP sync, with a gate of no
  pending S2-10 order for the evaluated customers (S2-10 leaves orders pending
  for reasons unrelated to churn, such as seller, product, or invalid item,
  which would make a customer look inactive) and a read-only database user,
  checked against ADR-0010.
- F16 and F28, which S2-12 would feed, also stay without real data until that
  Sprint 3 task.
- Pending for Sprint 3 (review point C4): the gaps that block a verified run
  are counted over the whole files, not only up to the observation cutoff, so
  a later order still without a title blocks the run. Sprint 3 counts only
  exclusions dated up to the cutoff.
- In title-issue mode, 15 orders are excluded as ambiguous, including orders
  whose titles were reversed or conflicting anywhere in the extract. That uses
  information that may postdate a warning snapshot.
- The result depends on the optional `customer-mapping.csv`, which is outside
  the delivered spreadsheets. It was absent in the review rerun, and the report
  shows `Mapped name only order lines: 0`.
- The pinned `numpy==2.4.4` also applies to `clean-history.py`, whose tests
  pass in CI. If the history-load environment is rebuilt from `develop`, run
  `analysis/test-clean-history.py` first.
- The offline CSV is the proposed F27 data contract. API and database schemas,
  migrations, production delivery, and scheduled jobs are outside this change.
- The local source and customer-level outputs remain inside the ignored data
  tree. The report contains aggregate data.
- The current source contains eight conflicting billed orders before title
  matching, and the title join flags 15 ambiguous and 27 unmatched orders.
  Known gaps keep the title-based result exploratory even when the caller
  attests the source.
  Among orders dated through September 28, the source audit counted 29 usable
  order identities without an eligible title date and 23 orders without a
  usable identity. An earlier cutoff reduces exposure to the latest omissions
  and still requires an independent coverage confirmation.

## Validations executed

- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py`
  produced `Ran 6 tests` and `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py`
  produced `Ran 13 tests` and `OK`.
- The five existing Python analysis suites produced `Ran 9 tests`, `Ran 11 tests`,
  `Ran 36 tests`, `Ran 15 tests`, and `Ran 16 tests`, each followed by `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/train.py` produced
  `Aggregate churn report written.`. Git excludes both private output paths.
- `pnpm exec openspec validate churn-risk-model --strict --no-interactive`
  produced `Change 'churn-risk-model' is valid`. The independent Gate 2 code
  review passed, including three targeted regression tests.
- `pnpm format:check` produced `All matched files use Prettier code style!`.
- `pnpm verify` returned 0 with two Vitest workers. It reported 870 backend
  tests, three architecture tests, and 13 strict OpenSpec items passed.
- `pnpm test:coverage` returned 0 with two workers and 870 tests passed.
  V8 reported 93.17% statements, 90.58% branches, 90.71% functions, and
  94.15% lines.
- `pnpm test:integration` reported `22 passed (22)` test files and
  `393 passed (393)` tests against PostgreSQL in Docker.
- `pnpm build` returned 0 after TypeScript verification and compilation.
- `pnpm test:container` is not applicable to this offline change.

### Billing-date follow-up

- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py` produced `Ran 9 tests` and `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py` produced `Ran 16 tests` and `OK`. The synthetic fixtures verify both the successful private score path and the refusal to publish when billing coverage has a known gap.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/train.py --billing-date-source title-issue` produced `Aggregate churn report written.` and reproduced the 10/14, 0/14, and 14/14 event counts (earlier run, before the order recovery).
- The independent Gate 2 review passed the follow-up, including focused coverage and billing-source fingerprint tests.
- The legacy Python suites passed again with 87 tests.
- `pnpm verify` passed 870 backend tests, three architecture tests, and 13 strict OpenSpec checks. `pnpm test:coverage` reported 94.15% line coverage with 870 tests, and `pnpm build` passed.
- `pnpm test:integration` passed 22 files and 393 tests against local PostgreSQL in Docker.

### Corroborated order recovery follow-up

- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py` reported `Ran 11 tests` and `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py` reported `Ran 18 tests` and `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/train.py --billing-date-source title-issue --explore-through 2026-09-28` reproduced the aggregate result. Running the same command with `2026-09-30` reproduced the second comparison.
- Gate 2 passed after the CNPJ mapping regression was fixed. The privacy checks confirmed both private output paths are ignored and the exploratory run produced neither artifact.
- `pnpm verify` passed 870 backend tests, three architecture tests, and 13 strict OpenSpec checks. `pnpm test:coverage` passed 870 tests with 94.15% line coverage. Both ran with one Vitest worker after the initial authentication timeout.
- `pnpm test:integration` passed 22 files and 393 tests against local PostgreSQL in Docker.

### Review follow-up (2026-12-05)

#### Cutoff rule, written before the rerun

The versioned report uses the full title-based window, with no
`--explore-through`. Neither earlier date was fixed before results were seen,
and with about 14 events one event moves recall by about seven points, so
choosing the window after the result could favor the model. The runs through
2026-09-30 and 2026-09-28 are sensitivity checks only. All three results are
recorded below, whatever they show.

#### Rerun results

| Window                               | Events at a 30-day lead | Customers flagged (model / paired rule) | Correct |  Median lead | Paired rule (same number of flagged customers) |
| ------------------------------------ | ----------------------: | --------------------------------------: | ------: | -----------: | ---------------------------------------------- |
| Full (through 2026-09-30, versioned) |         10/13 (76.923%) |                               112 / 112 | 13 / 13 | 71 / 71 days | 12 days or more                                |
| Through 2026-09-30                   |         10/13 (76.923%) |                               112 / 112 | 13 / 13 | 71 / 71 days | 12 days or more                                |
| Through 2026-09-28                   |         10/14 (71.429%) |                               111 / 112 | 13 / 13 | 73 / 73 days | 10 days or more                                |

The full window and the September 30 run are the same window: the last
reconciled billing date is September 30. The strict 60-day rule detected 0
events at a 30-day lead in every window. The 10/14, 0/14, and 14/14 counts in
the billing-date follow-up above come from an earlier run, before the order
recovery; with the recovery, the September 28 rerun counts 13/14 for the
strict rule with any lead.

#### Review follow-up checks

- Each correction started with a failing test: `test-build-features.py`
  failed with `Ran 13 tests` and `FAILED (failures=4)` for the title coverage
  end, and `test-train-score.py` failed for the verified-run source, the main
  reason, the report staging folder, the customers already lost, the
  construction sensitivity, the comparison at the same number of flagged
  customers, and the result sentence when the paired rule matches the model.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py`
  reported `Ran 13 tests` and `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py`
  reported `Ran 25 tests` and `OK`.
- The six other Python analysis suites reported `Ran 9`, `11`, `36`, `15`,
  `17`, and `24 tests`, each with `OK`.
- `pnpm format:check` and `git diff --check` were clean. `pnpm verify` passed
  1,398 backend tests, three architecture tests, and 19 strict OpenSpec items.
  `pnpm test:coverage` passed 1,398 tests with 95.65% line coverage, and
  `pnpm build` passed. The diff does not touch `src/`, `prisma/`, or the
  `Dockerfile`, so the integration and container tests were not run.

## Related artifacts

- [Proposal](../../openspec/changes/churn-risk-model/proposal.md)
- [Capability specification](../../openspec/changes/churn-risk-model/specs/customer-churn-risk/spec.md)
- [Design](../../openspec/changes/churn-risk-model/design.md)
- [Tasks](../../openspec/changes/churn-risk-model/tasks.md)
- [Validation report](../../analysis/reports/churn-model.md)
- [ADR-0020](../adr/0020-private-churn-scores-handoff-to-f27.md)

## Usage

Follow the [analysis README](../../analysis/README.md#churn-risk-model-s2-12)
for exploratory training, verified scoring, and local Python tests.

## Implementation notes

The ADR is warranted because F27 depends on a durable cross-feature data
contract. The classifier and its numeric dependencies stay inside the
analysis environment. The CI analysis job invokes both churn suites directly
under Python 3.14. The local commands use the same isolated Python mode.

## S3-01 retraining (2026-12-06)

- The high band is the weekly list of the K highest scores, with ties by
  customer code; the next K are medium and the rest low. K = 10 for the whole
  company is a provisional example until the client answers on Monday,
  2026-12-07 (list size, scope, and deadline).
- New features compare each customer with their own rhythm: median interval,
  gap ratio, interval trend, spend against their quarterly average, and the
  change in the worst payment delay known at the snapshot.
- Six monthly windows with the label horizon purged compare the model, the K
  customers longest without an order, and the strict 60-day rule at the same K.
  The totals count each event once.
- Synthetic history (`synthetic-history.py`, five seeds, parameters fixed
  before the first run): the model warned more lost customers 30 or more days
  ahead than the days rule in five of five seeds (31/11, 32/16, 29/15, 33/20,
  26/13), warned the decline profile earlier (median 58 against 27 days), and
  flagged construction pauses less (135 against 605 customer-weeks). In the
  negative control it led in one seed of five, by two, and tied the others.
  This proves the model learns the signals placed in the data, not that it
  ranks DistriLux customers correctly.
- Real history (clean S2-10 generation, aggregate only): 17 events counted
  once; the model warned 16 at least 30 days ahead and the days rule 17, a tie
  by the margin fixed before the run, so the S3-02 list uses the days rule.
  Correct flags were 95 of 260 for the model and 83 of 260 for the rule. 20
  customers were left out by the pending-history gate. The generation has no
  customer segment, so the 120-day construction comparison is non-evaluable on
  it.
- The private list header is `customer_code,band,reason,reason_text,computed_on`,
  with no seller (ADR-0004, RN-08), and the calculation date can be at most 35
  days after the model cutoff.
- Tests: `test-build-features.py` 21, `test-train-score.py` 34, and
  `test-synthetic-history.py` 8, all `OK`; Red evidence in the OpenSpec tasks.
