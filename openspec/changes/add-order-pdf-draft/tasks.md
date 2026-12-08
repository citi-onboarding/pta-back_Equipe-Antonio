Each Red, Green and Refactor step needs the developer's confirmation before the next one. T-numbers are the test table of the approved prompt.

## 1. SDD

- [x] 1.1 Developer reviews proposal, spec, design and tasks; `openspec validate add-order-pdf-draft --strict` passes

## 2. Line rules

- [x] 2.1 Red: write the unit tests for the line classification (T03, T04, T05) and see them fail
- [x] 2.2 Green: implement the pure line rules
- [x] 2.3 Refactor with tests green

## 3. Agent run: guard, purpose and extractor

- [x] 3.1 Red: write the unit tests for the tool guard, governance purpose, catalog ranking and extractor (T15, T17) and see them fail
- [x] 3.2 Refactor from green to green: move the model loop to the shared tool loop, triage tests unchanged
- [x] 3.3 Green: per-purpose guard, governance purpose and extra step, `order_extraction` in both enums, catalog ranking and extractor
- [x] 3.4 Refactor with tests green

## 4. Persistence

- [x] 4.1 Red: write the integration test for claim, takeover and token check (repository half of T11) and see it fail
- [x] 4.2 Green: migration, Prisma schema and generated client, import repository
- [x] 4.3 Refactor with tests green

## 5. Use case and routes

- [x] 5.1 Red: write the integration tests (T01, T02, T06–T10, concurrent half of T11, T12–T14, T16, T18–T20) and see them fail
- [x] 5.2 Refactor from green to green: extract `assertCanDraft` and export the draft limits from the orders service
- [x] 5.3 Green: use case, routes, composition and OpenAPI registration
- [x] 5.4 Refactor with tests green
- [x] 5.5 Red: write unit and integration tests for 90-day `printedText` expiry hiding and `purgeExpiredPrintedText(now)` (D9) and see them fail
- [x] 5.6 Green: make `printed_text` nullable, index `order_import_lines(triage_document_id)`, hide expired/missing `printedText` on read, and implement `purgeExpiredPrintedText(now)`
- [x] 5.7 Refactor with tests green

## 6. Consolidation

- [x] 6.1 Regenerate `openapi.json`; write the ADR, its index row and the privacy update; add the contract line to the workspace `context/projeto.md`
- [x] 6.2 Run format check, `verify` (typecheck, lint, tests, architecture, `openspec validate --strict`, contract), coverage, integration tests, build and container test, keeping the real output
- [x] 6.3 Verify scope, then write the change document and its index row
- [ ] 6.4 Commit with `[task:S3-03]`, run gate 2 and open the pull request to `develop` for Antonio
