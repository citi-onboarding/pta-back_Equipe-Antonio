## 1. SDD and branch preflight

- [x] 1.1 Confirm `develop` against the remote, record the current commit, and reconcile this planning branch if it moved; preserve the S2-13 branch as a separate source until it merges.
- [x] 1.2 Re-read the task, repository rules, this proposal/spec/design, and the S2-13 governance port; align each spec scenario with the S2-14 prompt's test matrix.
- [x] 1.3 Validate `govern-ai-agent-runs` strictly, obtain an independent Portão 1 `PASSA`, and record Antonio's reading of the high-risk prompt before code.

## 2. Red — audit storage and cost

- [x] 2.1 Explain the Red in Portuguese, obtain any still-required phase authorization, and write failing assertions for run opening, step order/summary boundary, completion, partial failures, usage totals, and the 4,120/310-token example.
- [x] 2.2 Write failing database integration assertions for the additive migration, run/step persistence, running/failed/refused states, and cost visible on in-progress runs; run them to assertion failure.
- [x] 2.3 Write failing assertions for positive safe price/limit env values, invalid usage, uncached requests, and unexpected cache usage that blocks later model activity/admission.

## 3. Red — tools, retry, budget, and API

- [x] 3.1 Write failing assertions for declared customer tools, denied unknown tools, prompt-injection attempts, safe logs/steps, and zero invocations of forbidden actions.
- [x] 3.2 Write failing assertions for a valid second structured result, two invalid results, and no retry on refusal/timeout/tool/storage failure; both model responses count in one run.
- [x] 3.3 Write failing assertions for below-limit admission, exact-limit refusal, 503 text, refused audit row, and deterministic concurrent admissions near the limit. The HTTP/PostgreSQL assertions passed in CI.
- [x] 3.4 Write failing Supertest and integration assertions for ADMIN list/detail/pagination/totals, empty/missing/invalid inputs, 401/403, validated responses, and generated OpenAPI.
- [x] 3.5 With the published S2-13 branch stacked, write end-to-end assertions for triage budget refusal (`failed` PDF/503/refused run), no-key 503 before storage, typed invalid-output retry, denied tool, and successful safe run accounting with synthetic PDFs and recorded model responses. The 16-file/231-test PostgreSQL CI run passed.

## 4. Green — minimal behavior

- [x] 4.1 Explain the Green in Portuguese and obtain any still-required phase authorization; add the new Prisma models and additive migration for `agent_runs`/`agent_run_steps` without editing applied migrations.
- [x] 4.2 Implement injected audit recording, safe bounded steps, integer cost calculation, env validation, and fail-closed handling of invalid or cached usage to pass the audit/cost tests.
- [x] 4.3 Implement purpose-scoped tool admission, typed structured-output retry, and spending admission/refusal to pass the security and budget tests.
- [x] 4.4 Implement the ADMIN read module, Zod request/response schemas, OpenAPI registration, and app composition to pass the HTTP tests.
- [x] 4.5 Reconcile the published S2-13 port and OpenSpec, replace its generic invalid-output boundary with a typed error, inject the governance implementation, and pass the end-to-end integration tests in PostgreSQL CI.

## 5. Refactor and consolidation

- [x] 5.1 Explain the Refactor in Portuguese and obtain any still-required phase authorization; simplify the code without changing scenarios and rerun the narrow tests.
- [x] 5.2 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm test:integration`, `pnpm build`, `pnpm test:container`, and strict change validation under Node 22 with Docker; record actual outputs and limitations. (Executed via direct Node 22 entry points locally because Corepack could not reach npm registry; `pnpm 12.5.1` ran inside Docker during container smoke.)
- [x] 5.3 Write the change summary from `docs/templates/change.md`, evaluate an ADR using `docs/templates/adr.md`, and prepare the PR text with the research plan, migration/rollback, concurrency margin, fake-vs-real evidence, and actual gates.
- [ ] 5.4 Obtain independent Portão 2 review; correct only proved blockers, rerun affected gates, and seek the same reviewer's single limited conference if required.
- [ ] 5.5 Push, PR, review request, DocuData changes, and OpenSpec archive only under their applicable explicit Kaio authorizations; observe CI and Antonio's actual approval before declaring the task complete.

## 6. Review corrections (2026-12-02)

- [x] 6.1 Write failing assertions for the `AI_TRIAGE_ENABLED` switch (accepted and rejected values; 503 before storage with the key and the switch off), then compose the triage execution only with the key and the switch on.
- [x] 6.2 Truncated responses and exhausted tool turns are not retried (covered with 6.5).
- [x] 6.3 Four prices including cache creation and read, document prompt caching, and no unpriced state.
- [x] 6.4 Budget reservation with a serialized opening, release on finish, and the pre-call cut-off.
- [x] 6.5 Failure categories in the record and in the triage log, including tool failure and unexpected stop reason.
- [x] 6.6 Hourly per-user upload limit, documented in OpenAPI.
- [x] 6.7 Budget check before the PDF is stored, with a nullable document reference.
- [x] 6.8 Denied tool steps name the reduced requested tool.
- [x] 6.9 Per-attempt steps, price table by model, and the model mismatch warning.
- [x] 6.10 Requesting user stored and exposed to ADMIN; user deletion restricted.
- [x] 6.11 Tests for invalid tool input, recorded thinking blocks, truncation, and the spent budget upload.
- [x] 6.12 Smoke priced from the model table with the pre-call hook; ADR, change summary, and environment example updated.
