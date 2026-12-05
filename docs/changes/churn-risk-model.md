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
- Through September 30, the candidate flagged 10 of 13 events (76.923%) with
  at least 30 days of lead. Through September 28, it flagged 10 of 14 (71.429%).
  The strict 60-day rule flagged zero in both windows at the matched lead.
  These results are exploratory.
- Formal RN-18 validation and real scores depend on verified billing-history
  completeness through the observation cutoff. The 120-day construction-company
  comparison needs verified historical segment membership.
- Verified runs can generate a localized reason, risk band, and ISO scoring
  date for each confirmed active buyer with a prior billed order. The customer
  workbook statuses `Ativo` and `ok` both qualify. The workbook contains
  107 active, 10 blocked, and 3 inactive customer codes.

## Impact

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
- `analysis/.venv/Scripts/python.exe -I analysis/churn/train.py --billing-date-source title-issue` produced `Aggregate churn report written.` and reproduced the 10/14, 0/14, and 14/14 event counts.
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
