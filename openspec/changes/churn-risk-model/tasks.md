## 1. SDD

- [x] 1.1 Map T01–T10 and V01–V05 to the customer churn risk specification and design.
- [x] 1.2 Validate the change with strict OpenSpec validation.

## 2. Red

- [x] 2.1 With the developer's confirmation, write feature and snapshot tests covering billed-order aggregation, churn events, censoring, historical title state, normalization, and quarantine.
- [x] 2.2 Write training, validation, and score tests covering temporal isolation, early-warning metrics, reproducibility, private handoff, and failure-safe publication.
- [x] 2.3 Run the narrow tests against the missing behavior and retain the failure evidence.

### Red evidence

- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py` returned 1 with `Ran 6 tests` and `FAILED (failures=6)`. The churn feature entry point is pending.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py` returned 1 with `Ran 10 tests` and `FAILED (failures=10)`. The training and scoring entry points are pending. The Git exclusion test passed. One test reports two failed subtests, one for each command.

## 3. Green

- [x] 3.1 With the developer's confirmation, pin compatible analysis dependencies and implement historical feature and label construction.
- [x] 3.2 Implement time-separated training, early-warning metrics, construction-company sensitivity, and the aggregate report.
- [x] 3.3 Implement reproducible scoring and the private F27 handoff, then run the narrow tests.

### Green evidence

- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py` returned 0 with `Ran 6 tests` and `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py` returned 0 with `Ran 10 tests` and `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/train.py` wrote the aggregate report for the local spreadsheets. It used order dates as a proxy and did not publish a model or scores.

## 4. Refactor

- [x] 4.1 With the developer's confirmation, review the implementation for reusable parsing and clear time-boundary logic, and rerun the narrow tests.

### Refactor evidence

- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py` returned 0 with `Ran 6 tests` and `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py` returned 0 with `Ran 13 tests` and `OK`, including the regressions from independent review.
- The aggregate report reproduced the 11/15 model, 0/15 matched-lead baseline, and 15/15 shorter-lead baseline results. Formal validation remains non-evaluable.

## 5. Consolidation

- [x] 5.1 Run the pipeline against verified inputs or record non-evaluable findings, and execute privacy checks V01–V05.
- [x] 5.2 Document commands, artifacts, and limitations in the analysis README and report.
- [x] 5.3 Run existing analysis tests and the repository format, lint, typecheck, test, coverage, integration, build, and strict OpenSpec gates.
- [x] 5.4 Record the change summary and ADR decision, complete the independent review, and prepare the pull request body.
