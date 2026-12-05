## 1. SDD

- [x] 1.1 Record decisions D1 (only what S2-10 stores: file, line, action, reason) and D2 (the list holds corrected, discarded and pending lines), Kaio, 2026-12-04, in the task prompt and the proposal.
- [x] 1.2 Write the `history-load-report` spec with summary, list, failure and authorization scenarios.
- [x] 1.3 Pass gate 1 (independent review of the task prompt and this change) before any test or production code.

## 2. Red: the developer writes failing tests, one slice at a time

Each Red run must fail on an assertion, not on an import or the environment. When the module does not exist yet, a minimal stub that only lets the test reach its assertion is allowed and recorded in `tdd-evidence.md`.

- [x] 2.1 Router (Supertest, fake reader, `src/modules/history-load/history-load.router.test.ts`): ADMIN summary and list with the declared fields; empty state; query defaults and pass-through of `file`, `type`, `page`, `pageSize`; invalid queries → 400 with no read; SELLER, MANAGER, FINANCE → 403 and anonymous → 401 with no read; an extra contact-like field from the reader is absent from both responses.
- [x] 2.2 Repository (PostgreSQL integration, `src/modules/history-load/history-load.repository.integration.test.ts`): latest completed run by start then id; newer failed, interrupted, running and `erp_sync` runs ignored; second completed run with another generation replaces the first without mixing decisions; problems grouped by file, action and reason without `loaded`/`accepted`; list filters, order, paging, page past the end, unknown filters; no completed run → empty.
- [x] 2.3 Mounted app (PostgreSQL integration, `src/app/history-load-access.integration.test.ts`): the routes answer ADMIN after the real session middleware; SELLER, MANAGER and FINANCE → 403; no token, unknown token and expired session → 401.
- [x] 2.4 Contract (`src/modules/history-load/history-load.openapi.test.ts`): both paths are in the generated document with the session scheme, 200/400/401/403 responses, and no response property named like a contact field (name of a contact, phone, e-mail).

## 3. Green

- [x] 3.1 Add the query and response schemas and the router with `requireRole("ADMIN")` and `sendValidated`.
- [x] 3.2 Add the repository reads (latest completed run with counts, grouped problems, issue page and total).
- [x] 3.3 Mount the router in `create-app.ts`, register the OpenAPI paths in `create-api-contract.ts` and regenerate `openapi.json` with `pnpm openapi:generate`.

## 4. Refactor

- [x] 4.1 Review names, duplication and query shape with all tests green; no behavior change.

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm test:integration` and `pnpm build`; record the result lines.
- [x] 5.2 Run `openspec validate add-history-load-report --strict`.
- [x] 5.3 Write `docs/changes/add-history-load-report.md` from `docs/templates/change.md` and record the ADR evaluation.
- [x] 5.4 Pass gate 2 (independent diff review) before the pull request.

## 6. Session review corrections (Antonio, 2026-12-05)

- [x] 6.1 Merge `origin/develop` (with #25, #27 and #33) into the branch and rerun the gates.
- [x] 6.2 Choose the latest completed load by `id desc`, as the production guide does; test a later load with an earlier start time.
- [x] 6.3 Keep the length limits on the query only and cap `page` at 100000; tests for a 65-character reason and a 205-character file name (200) and `page=100001` (400).
- [x] 6.4 Add `loaded` to each file of the summary; regenerate `openapi.json`.
- [x] 6.5 Write through the S2-10 `writePreparedHistory` with the real reasons and a title line with two correction reasons, check the summary and the list, and write the same generation again without duplicates (`src/app/history-load-report.integration.test.ts`; D73: the S2-11 acceptance of the table contract).
- [x] 6.6 Derive `ProblemAction` and `HistoryLoadIssueQuery` from the schemas.
- [x] 6.7 Archive this change and add it to `docs/changes/README.md`.
