---
change_id: churn-risk-model
date: 2026-12-02
status: in-progress
owners: [data]
tags: [s2-12, churn, analytics]
related_adrs: [ADR-0017]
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
- On the local order-date proxy, the candidate flagged 11 of 15 events with at
  least 30 days of lead. The strict 60-day rule flagged 0 of 15 at that lead
  and 15 of 15 with any advance warning.
- Formal RN-18 validation, real scores, and historical construction-company
  sensitivity are non-evaluable with the available sources. The billing source
  needs historical date and status semantics. The construction comparison needs
  verified historical segment membership.
- Verified runs can generate a localized reason, risk band, and ISO scoring
  date for each confirmed active buyer with a prior billed order.

## Impact

- The offline CSV is the proposed F27 data contract. API and database schemas,
  migrations, production delivery, and scheduled jobs are outside this change.
- The local source and customer-level outputs remain inside the ignored data
  tree. The report contains aggregate data.
- The measured recall moves by about 6.7 percentage points per event. The
  order loader quarantined 380 conflicting billed orders, which limits coverage.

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

## Related artifacts

- [Proposal](../../openspec/changes/churn-risk-model/proposal.md)
- [Capability specification](../../openspec/changes/churn-risk-model/specs/customer-churn-risk/spec.md)
- [Design](../../openspec/changes/churn-risk-model/design.md)
- [Tasks](../../openspec/changes/churn-risk-model/tasks.md)
- [Validation report](../../analysis/reports/churn-model.md)
- [ADR-0017](../adr/0017-private-churn-scores-handoff-to-f27.md)

## Usage

Follow the [analysis README](../../analysis/README.md#churn-risk-model-s2-12)
for exploratory training, verified scoring, and local Python tests.

## Implementation notes

The ADR is warranted because F27 depends on a durable cross-feature data
contract. The classifier and its numeric dependencies stay inside the
analysis environment. The CI analysis job invokes both churn suites directly
under Python 3.14. The local commands use the same isolated Python mode.
