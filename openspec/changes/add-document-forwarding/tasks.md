## 1. SDD

- [x] 1.1 Plan the task (prompts/S3-18-back.md), Gate 1 approved by Alam on 2026-12-09.
- [x] 1.2 Write this change with the new capability `document-forwarding`.

## 2. Block A — summary and suggestion (T01–T04, T11)

- [x] 2.1 Red: the developer writes analyzer, service and application tests; observe assertion failures.
- [x] 2.2 Green: extend the output schema, instructions, model outcome validation and the optional `forwarding` in the result.
- [x] 2.3 Refactor and rerun the affected tests.

## 3. Block B — table and repository (T05, T06)

- [x] 3.1 Red: repository integration tests for the confirmation, double click and other destination.
- [x] 3.2 Green: additive migration, Prisma model and repository.
- [x] 3.3 Refactor.

## 4. Block C — routes and permissions (T07–T09, T13)

- [x] 4.1 Red: router and integration tests for every role, foreign document, expired document and paging.
- [x] 4.2 Green: forwards router mounted at `/api/v1/document-forwards`.
- [x] 4.3 Refactor.

## 5. Block D — purge (T10)

- [x] 5.1 Red: purge boundary test with a forwarded document.
- [x] 5.2 Green: `purgeExpiredSummaries` before the PDF step.
- [x] 5.3 Refactor.

## 6. Block E — OpenAPI (T12)

- [x] 6.1 Red: contract test for the four routes, their errors and the optional `forwarding`.
- [x] 6.2 Green: registration and `pnpm openapi:generate`.

## 6b. Audit fixes (scope audit, 2026-12-09)

- [x] 6b.1 Red: a malicious-instruction result drops the suggestion (superseded by 8.2: it now drops the whole `forwarding`); a sender whose role changed keeps the stored role in every list.
- [x] 6b.2 Green: `suggestedDestination` null on `maliciousInstruction` (superseded by 8.2: `forwarding: null`); migration `forwarded_by_role` and repository.
- [x] 6b.3 Refactor and fix the rollback text of the PR.

## 7. Consolidation

- [ ] 7.1 Run format, verify (lint, typecheck, unit), coverage, build, integration, container and `openspec validate --strict`; record real outputs.
- [ ] 7.2 Write `docs/changes/add-document-forwarding.md` and the ADR with the next free number.
- [ ] 7.3 Gate 2 review by one subagent; prepare the PR description with the plan, Gate 1 points and the contract for the web.

## 8. Review follow-up (Antonio, 2026-12-09)

- [x] 8.1 (61.1) Change the PR base to `develop` after #58 entered and merge `develop`; `goneProblem()` uses the shared `purgedFileDetail` text and the problem handler keeps both reduced paths.
- [x] 8.2 (61.2) Red then Green: a result whose model flags `maliciousInstruction`, or whose summary carries an e-mail or 11 or more digits, carries `forwarding: null`; the app test and the spec scenario "Instructions inside the PDF" now say so (this replaces 6b.2's "the summary stays").
- [x] 8.3 (61.3) Renumber the ADR to 0034 (0032 belongs to #60, 0033 to develop).
