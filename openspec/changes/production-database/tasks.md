## 1. SDD

- [x] 1.1 Review proposal, specifications and design against the task and test scenarios T01–T13.
- [x] 1.2 Validate the change with strict OpenSpec validation.

## 2. Red

- [x] 2.1 Write and run failing seed and provisioning tests for valid input, invalid input, secrets, retries, concurrent invocations and failure recovery.
- [ ] 2.2 Write and run failing checks for the operational guide and guarded production commands.

## 3. Green

- [x] 3.1 Add the production seed guard and validated account provisioning using existing helpers.
- [x] 3.2 Add the private output handling, safe failure recovery and ignored directory.
- [x] 3.3 Write the production operations guide with backup, TLS, migration, sync and restore steps.

## 4. Refactor

- [x] 4.1 Improve readability without changing behavior and rerun focused tests.

## 5. Consolidation

- [x] 5.1 Rehearse the guide with synthetic data on a clean local database and record sanitized evidence.
- [ ] 5.1a Run the single real ERP rehearsal in Antonio's approved private environment.
- [x] 5.2 Run format, verify, coverage, integration, build, container and strict validation gates.
- [ ] 5.3 Compare the original task with implementation and obtain independent Gate 2 review.
- [ ] 5.4 Prepare the change summary and PR with evidence and pending production steps.
