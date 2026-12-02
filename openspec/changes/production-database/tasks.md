## 1. SDD

- [x] 1.1 Review proposal, specifications and design against the task and test scenarios T01–T13.
- [x] 1.2 Validate the change with strict OpenSpec validation.
- [x] 1.3 Add the requirements and scenarios for the S2-01 corrections: trimmed fields, rejected characters, seller codes checked against customers, seed accounts in the target database, actionable errors, empty lines, command options, ordered rollout, connection variant per step, guarded restoration and failure handling. Record the region, order and seller decisions in the design.

## 2. Red

- [x] 2.1 Write and run failing seed and provisioning tests for valid input, invalid input, secrets, retries, concurrent invocations and failure recovery.
- [x] 2.2 Write and run failing checks for the operational guide and guarded production commands. Done as the rehearsal in 5.5: every refusal of the guard function and each forced failure ran against a local PostgreSQL before the guide was accepted.
- [x] 2.3 Write and run failing integration cases for the corrections: seller code and characters, seed accounts in the database, exact error messages and the cleanup of the staged file.

## 3. Green

- [x] 3.1 Add the production seed guard and validated account provisioning using existing helpers.
- [x] 3.2 Add the private output handling, safe failure recovery and ignored directory.
- [x] 3.3 Write the production operations guide with backup, TLS, migration, sync and restore steps.
- [x] 3.4 Trim the email and the seller code, refuse the replacement and control characters, and check new sellers against the synchronized customers with an explicit option.
- [x] 3.5 Refuse seed accounts found in the target database and report actionable errors that never include a cell value or connection details.
- [x] 3.6 Rewrite the operations guide as numbered steps: the ERP synchronization before the accounts, the connection variant chosen per step, a guarded restore step and a failure table.

## 4. Refactor

- [x] 4.1 Improve readability without changing behavior and rerun focused tests.

## 5. Consolidation

- [x] 5.1 Rehearse the guide with synthetic data on a clean local database and record sanitized evidence.
- [ ] 5.1a Run the single real ERP rehearsal in Antonio's approved private environment.
- [x] 5.2 Run format, verify, coverage, integration, build, container and strict validation gates. The container gate passed on the commit before the review fixes and again on the final commit; see 5.6.
- [x] 5.3 Compare the original task with implementation and obtain independent Gate 2 review. The review found no blocking defect in the code. Its findings on the guide, the specification and the tests were fixed or recorded in the pull request.
- [x] 5.4 Prepare the change summary and PR with evidence and pending production steps.
- [x] 5.5 Rehearse the rewritten guide from step 3 to step 11 on a local PostgreSQL 17 with TLS and a synthetic ERP, force each failure once and record only counts.
- [x] 5.6 Repeat `pnpm test:container` on the final commit, which the earlier runs could not reach for lack of memory. It passed on `7bb5964` when run alone with the browser closed.
