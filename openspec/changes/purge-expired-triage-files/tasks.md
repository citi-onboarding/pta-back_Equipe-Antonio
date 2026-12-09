## 1. SDD and review

- [x] 1.1 Align the retention scenarios, task plan and API contract with S3-02 and obtain independent Gate 1 approval.

## 2. Red

- [x] 2.1 Write repository integration tests for exact deadline, future documents, retained triage and AI costs, overlapping purge, batch rollback and retry, and late analysis completion after purge; observe assertion failures.
- [x] 2.2 Write HTTP and command tests for secret authorization, 200 count, 410 `application/problem+json` with the exact prescribed `detail`, retained list/detail result and steps before/after purge, and safe logs; observe assertion failures.

## 3. Green

- [x] 3.1 Implement the bounded repository purge and app-level operation.
- [x] 3.2 Extract secret comparison, add the scheduler route and local command, and update read behavior.
- [x] 3.3 Update runtime response validation and generated OpenAPI from the same schemas.

## 4. Refactor

- [x] 4.1 Simplify the implementation without changing behavior and rerun affected tests.

## 5. Consolidation

- [x] 5.1 Run install, format, lint, typecheck, unit, integration, OpenAPI, strict OpenSpec, coverage and build gates; record real outputs.
- [x] 5.2 Update operations guide, write ADR-0030 and the change summary using repository templates.
- [x] 5.3 Obtain independent Gate 2 review; prepare the PR description with the plan and evidence for Kaio's later publication request.

## 6. Review follow-up (after merging develop with S3-04)

- [x] 6.1 Red: unit and application tests expect the purge to clear expired pending and discarded contract proposal excerpts before the PDF bytes and to keep timely confirmed excerpts.
- [x] 6.2 Green: call `purgeExpiredEvidence` from `purgeExpiredTriageData` in the scheduler route and in `pnpm triage:purge`.

## 7. Second review follow-up (Antonio, 2026-12-09)

- [x] 7.1 Answer 410 with the purged-file detail to an order draft from a purged PDF and release the import reservation before any AI reading (58.1).
- [x] 7.2 Give each purge batch transaction an explicit `maxWait` of 10 s and `timeout` of 60 s (58.2).
- [x] 7.3 Cover a purge of more than one batch and ADMIN or MANAGER sessions without the scheduler secret (58.3).
- [x] 7.4 Record the clearing of pending and discarded contract proposal excerpts in ADR-0030 (58.4).
- [x] 7.5 Log a failed purge with `code: "TRIAGE_PURGE_FAILED"` and `at` only, never the error (58.5).
