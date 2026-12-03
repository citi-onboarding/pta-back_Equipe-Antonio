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

## 6. Billing date and active-status follow-up

- [x] 6.1 Record Red evidence for title-based billing dates (T11) and the confirmed active status alias (T12).
- [x] 6.2 With confirmation, implement title-based reconciliation and active alias normalization, then run the affected suites.
- [x] 6.3 With confirmation, review the implementation and repeat the verified local checks.
- [x] 6.4 Recalculate the aggregate validation report and update usage evidence and the PR draft.

### Billing-date and status Red evidence

- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py` returned 1 with `Ran 9 tests` and `FAILED (failures=3)`. Billing reconciliation is unavailable, and the customer loader still excludes the confirmed active alias.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py ChurnCommandTests.test_repeated_verified_runs_produce_the_same_private_scores_and_aggregate_report` returned 1 with `Ran 1 test` and `FAILED (failures=1)`. The confirmed active alias is absent from the generated score rows.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py ChurnCommandTests.test_title_billing_mode_reports_missing_dates_without_falling_back` returned 1 with `Ran 1 test` and `FAILED (failures=1)`. The command has no title-date source selector yet.

### Billing-date and status Green evidence

- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py` returned 0 with `Ran 9 tests` and `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py` returned 0 with `Ran 14 tests` and `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/train.py --billing-date-source title-issue` wrote the aggregate real-data report. It reconciled 4,202 orders and detected 10 of 14 churn events with a 30-day lead. The matched baseline detected 0 of 14. The real run withheld the model and scores because observation coverage remains unverified.
- A verified synthetic title history exercised training and scoring end to end. Three active buyers received scores, including a customer with status `ok`. Scoring refused a changed title file and kept the prior output.

### Billing-date and status Refactor evidence

- The feature suite reported `Ran 9 tests` and `OK`. The training and scoring suite reported `Ran 16 tests` and `OK`.
- A verified synthetic run published a private model and scored three active buyers. Altering the title file preserved the earlier CSV. A separate fixture with one billed order missing from the title history kept the result exploratory and withheld publication even with source attestation.
- The real title-based run reproduced the 10/14 model, 0/14 matched-lead baseline, and 14/14 shorter-lead baseline. The aggregate report shows 15 ambiguous and 27 unmatched title-based orders. A source cross-check found potentially omitted purchases in two of the observed inactivity spells.
- The follow-up PR draft records the exploratory verdict and the remaining billing-coverage and F27 dependencies. The formal delivery gate remains open.
