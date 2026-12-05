> Counts in sections 4 to 7 come from earlier runs. The review follow-up in
> section 8 and the change summary have the current numbers.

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

## 7. Corroborated order recovery and exploratory cutoff

- [x] 7.1 Record Red evidence for corroborated name-only order recovery (T13) and an earlier exploratory cutoff (T14).
- [x] 7.2 With confirmation, implement title-based recovery and the exploratory cutoff and run the affected suites.
- [x] 7.3 With confirmation, review the follow-up and reproduce the real-data report.

### Order recovery and cutoff Red evidence

- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py` returned 1 with `Ran 10 tests` and `FAILED (failures=1)`. The expected corroborated order was missing.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py ChurnCommandTests.test_earlier_exploratory_cutoff_uses_that_date_and_withholds_publication ChurnCommandTests.test_exploratory_cutoff_cannot_be_combined_with_attestation` returned 1 with `Ran 2 tests` and `FAILED (failures=3)`, counting two subtests. The exploratory cutoff option was absent.

### Order recovery and cutoff Green evidence

- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py` reported `Ran 10 tests` and `OK`.
- `analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py` reported `Ran 18 tests` and `OK`.
- The real title-based history reconciled 4,574 orders, including 372 recovered billed orders and both reviewed purchases. The exploratory window through September 30 detected 10 of 13 events at the required lead. The window through September 28 detected 10 of 14. The matched-lead baseline detected zero in both windows. No real model or scores were published.

### Order recovery and cutoff Refactor evidence

- The independent review found a legal-suffix collision in the existing CNPJ mapping route. The regression failed before the fix. The final feature suite reported `Ran 11 tests` and `OK`; the training and scoring suite reported `Ran 18 tests` and `OK`.
- The independent Gate 2 review passed after verifying exact legal-name handling and both exploratory cutoff scenarios.
- The real title-based command reproduced 10/13 through September 30 and 10/14 through September 28. The saved aggregate report (then) used September 28 and contains full-file reconciliation counts. The run withheld private model and score outputs.

## 8. Review follow-up (2026-12-05)

- [x] 8.1 Merge `develop` and resolve the ADR and change index conflicts.
- [x] 8.2 Record Red evidence for the verified-run source, the main reason, the title coverage end, the report staging folder, the customers already lost, the construction sensitivity, the comparison at the same number of flagged customers (T15), and the result sentence when the paired rule matches the model.
- [x] 8.3 Implement each correction and rerun the affected suites.
- [x] 8.4 Write the report cutoff rule before the rerun, then rerun the full window and the September 30 and September 28 windows with the real spreadsheets.
- [ ] 8.5 Sprint 3: verified run and real F27 list from the S2-10 tables, with gaps counted only up to the observation cutoff.

### Review follow-up Red evidence

- `test-train-score.py` with the three attestation tests returned `Ran 3 tests` and `FAILED (failures=1)`: order-date attestation exited 0.
- `test-train-score.py ChurnReasonTests` returned `Ran 2 tests` and `FAILED (failures=13)`, counting subtests.
- `test-build-features.py` returned `Ran 13 tests` and `FAILED (failures=4)`: the title coverage stayed at 2026-11-05.
- The Git ignore test, the customers already lost test, the construction sensitivity test, the comparison tests, and the result sentence tests each failed before their fix.

### Review follow-up Green evidence

- `test-build-features.py` reported `Ran 13 tests` and `OK`; `test-train-score.py` reported `Ran 25 tests` and `OK`.
- The full window and the September 30 window detected 10 of 13 events at a 30-day lead; the September 28 window detected 10 of 14. At the same number of flagged customers a rule of 12 days or more matched the model on customers flagged (112), correct customers (13), and median lead (71 days), with about 42% fewer weekly alerts (820 against 1,407).
