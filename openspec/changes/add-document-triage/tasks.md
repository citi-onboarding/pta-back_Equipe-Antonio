## 1. SDD and review gate

- [ ] 1.1 Recheck the branch base, repository rules, DocuData extraction, Kaio's 2026-12-01 decisions, S2-14's actual branch/owner, and the official SDK/PDF interfaces before implementation.
- [ ] 1.2 Verify every `document-triage` scenario has a planned test and every S2-13 checklist item maps to a requirement and test; update the external task prompt's scenario matrix.
- [ ] 1.3 Run strict `openspec validate add-document-triage --strict --no-interactive` and `pnpm spec:validate` with Node 22; correct planning errors.
- [ ] 1.4 Obtain an independent Portão 1 `PASSA` on task, prompt, proposal, spec, design and tasks before any production code or automated test.

## 2. Red — PDF admission and storage

- [x] 2.1 After the required Portuguese Red explanation and Kaio's phase-specific confirmation, write tests for multipart shape, media type, signature, 10,000,000-byte and 30-page limits, unparseable PDF, filename safety and no storage/model call on rejection; run the narrow tests and record assertion failures.
- [x] 2.2 Write tests for an additive `triage_documents` migration and repository insert, distinct IDs for repeated bytes, SHA-256 and 90-day deadline, nullable page count for unreadable files, safe terminal states and byte exclusion from JSON; run narrow and integration tests to observe Red.

## 3. Green — PDF admission and storage

- [x] 3.1 After the required Portuguese Green explanation and Kaio's phase-specific confirmation, add the minimum bounded multipart intake and PDF page-count dependency to pass 2.1, without OCR or page rendering.
- [x] 3.2 Add the minimum Prisma model, new additive migration and injected repository to pass 2.2; never edit an applied migration. Generate the Prisma client and run narrow/integration tests.

## 4. Refactor — PDF admission and storage

- [ ] 4.1 After the required Portuguese Refactor explanation and Kaio's phase-specific confirmation, simplify parsing/storage while preserving all tests; record covered and uncovered scenarios.

## 5. Red — authorized HTTP reads

- [x] 5.1 With a new Red explanation and confirmation, write tests for seller-owned/manager-wide list, page 1/default size 20/order/empty totals, detail/file, safe attachment headers, foreign and missing IDs, expired records, anonymous and forbidden roles. Seed an orphaned `processing` row and assert it is excluded from list items and totals while detail/file both return 404; run the narrow tests to assertion failures.
- [x] 5.2 Write OpenAPI contract tests for POST/list/detail/file schemas and documented 201/400/401/403/404/413/415/503 responses; run to assertion failures.

## 6. Green — authorized HTTP reads

- [x] 6.1 With a new Green explanation and confirmation, implement minimum Zod schemas, scoped/expiry-filtered repository reads, router and app composition to pass 5.1.
- [x] 6.2 Generate OpenAPI from the runtime schemas and implement response validation to pass 5.2; run narrow tests and `pnpm openapi:check`.

## 7. Refactor — authorized HTTP reads

- [ ] 7.1 With a new Refactor explanation and confirmation, remove duplication in authorization and serialization without weakening owner, role or expiry checks; record the case matrix.

## 8. Red — classification and customer verification

- [x] 8.1 With a new Red explanation and confirmation, write recorded-response tests for text order, scanned contract, other, a structurally valid PDF with an explicit model inability-to-read outcome, unique CNPJ, absent/ambiguous CNPJ, out-of-portfolio CNPJ, invented code and safe steps/observations; assert the unreadable result is persisted and returned as 201 with the literal reason and no business fields, then run to assertion failures.
- [x] 8.2 Write tests for document prompt injection, unknown tools, local read-only queries and absence of ERP/business mutations; run to assertion failures.
- [x] 8.3 Write tests for missing key before storage, unreadable 201, Claude refusal/timeout/invalid output and local customer lookup failure as 201 `failed`, at most one format retry, S2-14 spend refusal as 503, and safe logs/errors; run to assertion failures.

## 9. Green — classification and customer verification

- [x] 9.1 With a new Green explanation and confirmation, implement the injected Claude adapter using the official SDK, full PDF document block, explicit effort/timeout, strict read-only tool schemas, auto tool choice, structured output, safe per-call usage and tool-decision events, and `maxRetries: 0` to pass 8.1–8.3.
- [x] 9.2 Implement local customer adapters constrained by caller scope, code-side CNPJ confirmation, bounded options and safe observations/steps to pass 8.1–8.2.
- [x] 9.3 Implement the orchestrator's `processing` → terminal state flow, safe typed failures and an `AiRunGovernance` port with fail-closed production composition and test fakes; pass 8.3 without implementing S2-14's planned helpers in this branch.

## 10. Refactor — classification and customer verification

- [ ] 10.1 With a new Refactor explanation and confirmation, simplify the AI conversation and failure mapping while preserving strict tool and privacy invariants; record covered/uncovered cases and any required spec updates before further code.

## 11. S2-14 integration and consolidation

- [ ] 11.1 When S2-14 has an actual branch/commit, compare its recorder, tool guard, structured-output retry and spend guard with the port; reconcile any contract change in OpenSpec first, integrate it and run tests proving run/step/cost/denial behavior. Do not claim this task complete using fakes alone.
- [ ] 11.2 Update ADR-0010's privacy inventory to reflect the implemented flow and write a new ADR from `docs/templates/adr.md` for Gemini→Claude, direct PDF reading and 90-day Postgres storage; keep controller transfer/retention decisions visibly open.
- [ ] 11.3 Run narrow tests, `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm test:integration`, `pnpm build`, `pnpm test:container` and strict change validation with Node 22; record actual commands, environment and outputs.
- [ ] 11.4 Write `docs/changes/add-document-triage.md` from its template and a PR draft with the evaluation plan, two gates, migration/rollback and limitations. Use synthetic PDFs only until DistriLux/Antonio authorize real transfer; then evaluate the 18 real documents against independent human labels for low/medium effort without publishing personal data.
- [ ] 11.5 Obtain an independent Portão 2 review of the diff/tests/gates. Push, PR, requested review, DocuData changes and OpenSpec archive each require their applicable explicit Kaio authorization; human Antonio approval and CI are required before completion.

## 12. Antonio review follow-up — security and truthful results

- [x] 12.1 Recheck PR #23/#21 heads, S2-14 port, and current OpenSpec; record A1–A10 evidence and material decisions outside the repository. Validate this updated change and obtain an independent planning check for the new observable scenarios before coding.
- [ ] 12.2 Red: assert that a name-only tool response exposes no CNPJ and cannot establish an automatically selected customer; cover genuine CNPJ lookup, role scope and ambiguity. Assert zero/one/multiple/denied tool steps, partial failure, Brazilian-Portuguese server copy, safe diagnostics, Unicode filename/header and storage failure. Every Red must fail at the intended assertion. The Portão 2 follow-up assertions were written before the fixes, but their Red execution was blocked by missing local dependencies; this limit is recorded in the task evidence.
- [x] 12.3 Green: implement only the evidence-backed customer, steps, copy, diagnostic and filename boundaries without changing PDF retention, upload limits, cache policy or status codes.
- [x] 12.4 Refactor: preserve the same externally visible contract, simplify event wiring, and rerun the affected narrow tests.
- [ ] 12.5 Verify the four OpenSpec artifacts and prompt matrix, generated OpenAPI where relevant, Node 22 gates, Postgres integration and container conditionals; document actual output and limitations. Review the new diff independently before preparing a local PR-update draft.
- [ ] 12.6 Keep A1 capacity admission, A4 cache prices, A9 merge-order reconciliation and A10 recovery policy open until Kaio/Antonio decide. Do not modify an applied migration, enable prompt caching, use real customer PDFs or publish the branch under this task step.

## 13. Independent review of the corrected branch (2026-12-02)

- [x] 13.1 Cover a refusal answer and the options of the request (effort, timeout, `maxRetries: 0`) in the analyzer tests; each check was shown to fail when its line is removed.
- [x] 13.2 Make the checks that the PDF never reaches the log able to fail, and pin that the list and detail queries never select `content`.
- [x] 13.3 Red then Green: look a customer up by the digits of its CNPJ (scenario "Stored CNPJ with or without punctuation"), with an integration test against PostgreSQL.
- [x] 13.4 Correct the stale documentation: the change summary, this design, ADR-0015, `.env.example` and a comment of the smoke script.
- [x] 13.5 Decide what happens when the model skips the CNPJ lookup (a server-side lookup that only offers the customer as an option, a default `AI_EFFORT` of `medium`, or a stronger instruction in the prompt). Antonio decided on 2026-12-02: the server looks the CNPJ up and only offers the matches as options. How often the model skips the lookup is still measured on the 18 documents.
- [ ] 13.6 Give a customer lookup failure during a tool call, and an answer outside the schema, their own log category. Left for S2-14 (its item A5), which rewrites the same error mapping.

## 14. Third round after Antonio's decisions (2026-12-02)

- [x] 14.1 Red then Green: look up on the server a 14-digit CNPJ that the model answered without looking it up, and only offer the matches as options (scenarios "Model answers a CNPJ it did not look up", "Unlooked-up CNPJ outside the seller portfolio" and "Unlooked-up CNPJ with no match falls back to the name search").
- [x] 14.2 Red then Green: make the triage name search ignore case and accents (scenario "Name search ignores case and accents"), with an integration test against PostgreSQL.
- [x] 14.3 Update ADR-0015, this design and the change summary, then run the gates and strict change validation. Gates run on 2026-12-02: `format:check`, `verify` (725 tests, 11 spec items), `test:coverage`, `test:integration` (335 tests in 18 files), `build` and `test:container`.

## Open until S2-14 and the evaluation

The boxes above stay unchecked on purpose when they depend on S2-14 being merged (11.1, 13.6), on the 18 real PDFs evaluated after the ADR-0010 decisions (11.4, 11.5, 12.6), or on a review step that is not recorded in this repository (1.1 to 1.4, the refactor phases 4.1, 7.1 and 10.1, 12.2, 12.5). Box 11.2 stays unchecked because ADR-0010's inventory is not updated: ADR-0015 is written, but the transfer and retention decisions belong to DistriLux and Antonio. Do not archive this change before they are done.
