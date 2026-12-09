## 1. SDD

- [x] 1.1 Confirm the remote develop base and compare the customer-lookup requirements with the S2-21 delta.
- [x] 1.2 Specify the recent list, overdue disclosure, safe failures, and contract while preserving the complete Customer search requirement.
- [x] 1.3 Record Antonio's review of D1–D4 before editing code.

## 2. Red

- [x] 2.1 Write and run mounted-route PostgreSQL tests for ordering, limit, role access, exact seller isolation and transfers (T01–T04).
- [x] 2.2 Write and run integration tests for non-draft statuses, historical sources, and Recife boundaries (T05–T06).
- [x] 2.3 Write and run integration and injected-clock unit tests for overdue disclosure, parity with the record, and preservation of search order, cap and empty results (T07–T10).
- [x] 2.4 Write and run tests for redaction, stored-data reads, response time, and the generated OpenAPI contract (T11–T13). Extend exact summary assertions and integration cleanup.
- [x] 2.5 Record the Red commands and expected failures, then obtain explicit confirmation for Green.

## 3. Green

- [x] 3.1 Add scoped snapshot queries for recent customers and unpaid due dates. Keep current portfolio conditions in the queries.
- [x] 3.2 Wire both customer lists to snapshot reads, preserve search behavior, and share the overdue calculation with the customer record.
- [x] 3.3 Add the validated recent route and response schema, regenerate OpenAPI, and keep the record schemas intact.
- [x] 3.4 Rerun the focused tests, record the passing results, and obtain explicit confirmation for Refactor.

## 4. Refactor

- [x] 4.1 Review the query and service changes for duplication and module boundaries, extract only shared behavior, and rerun the focused tests.

## 5. Consolidation

- [x] 5.1 Run the applicable verification gates, including integration tests, typecheck, strict OpenSpec validation and the generated contract check. Save the command outputs.
- [x] 5.2 Write the change summary and an ADR for D1–D5, and update both documentation indexes.

## Release workflow

Obtain explicit confirmation immediately before archiving the change. After archiving, record the API contract in shared project context and create the signed S3-14 commit. Obtain Gate 2 for that commit and prepare the PR with both verdicts, validation evidence and the research plan. The team assigns another operator to review the PR before Antonio reviews and merges it.
