## 1. SDD

- [x] 1.1 Review this change against the task and record the independent gate, the manager's approval, and Antonio's pre-code review before writing tests or production code. Recorded in Antonio's review and fix plan of 2026-12-09 (plan 03, back #57 + mobile #14), which accepts ADR-0031.
- [x] 1.2 Review the contract, finance approval, time, and authentication behavior and validate the OpenSpec change strictly.

## 2. Red

- [x] 2.1 Write contract tests for exact volume and window boundaries, configured defaults, the amendment deadline, expiry, and parity between the list and feed.
- [x] 2.2 Write calendar and finance tests for weekday addition, Recife midnight, weekend cutoff, recent and future transitions, missing transitions, and exit from the queue.
- [x] 2.3 Write unit and PostgreSQL integration tests for role and reader access, reassignment, unusable seller codes, absent and expired sessions, and ADMIN.
- [x] 2.4 Write HTTP tests for response shape, links and fallback, stable order, safe failures and logs, independent retries, and the OpenAPI operation.
- [x] 2.5 Run the narrow suites and record failures for the expected missing behavior.

## 3. Green

- [x] 3.1 After the Red checkpoint, add the effective contract window and weekday helpers.
- [x] 3.2 Add the scoped contract reader and focused finance status-history reader, with safe storage failures.
- [x] 3.3 Compose and mount the notices route. Add the read service, role guard, response schema and generated OpenAPI operation.
- [x] 3.4 Rerun the narrow tests and PostgreSQL scenarios until all new behavior passes.

## 4. Refactor

- [x] 4.1 After the Green checkpoint, review shared projections, date use and role isolation. Simplify opportunities covered by the tests and rerun the affected checks.

## 5. Consolidation

- [x] 5.1 Run formatting, typecheck, lint, unit tests, architecture tests, strict OpenSpec validation, OpenAPI and skill checks, coverage, PostgreSQL integration and build.
- [x] 5.2 Write the change summary, evaluate the ADR and privacy documentation, and obtain independent Gate 2 review.
- [x] 5.3 Prepare the PR body for develop with the research plan, authorization and compatibility details, rollback notes, and validation evidence.

## 6. Review follow-up (2026-12-08)

- [x] 6.1 Red: the waiting-order notice names the seller (US-017: customer, seller and total).
- [x] 6.2 Green: read the order's seller with the finance queue entry and add it to the detail.
