## 1. SDD

- [x] 1.1 Review proposal, design and spec deltas against `prompts/S2-08.md`; run `openspec validate add-order-tracking --strict`
- [x] 1.2 Confirm the plan with the user before the first Red

## 2. Red (developer writes the failing tests first, one slice at a time)

- [x] 2.1 Schemas and contract tests (T15)
- [x] 2.2 List tests (T01, T02, T03, T04, T08, T09, T10, T12)
- [x] 2.3 Detail visibility and transfer tests, replacing the assertions of the old 403 read rule (T05, T06, T07, T13, T16)
- [x] 2.4 History test (T11)
- [x] 2.5 Safe failure test (T14)

## 3. Green

- [x] 3.1 Add the query, list and detail schemas and register the routes in the OpenAPI module
- [x] 3.2 Implement the visibility scope and the list (service, repository, router)
- [x] 3.3 Implement the detail with visibility and nullable credit
- [x] 3.4 Add the history to the detail
- [x] 3.5 Regenerate `openapi.json`
- [x] 3.6 Measure the list queries with 10,000 synthetic orders in a throwaway container, record both plans in `design.md` and add the index migration only above 50 ms

## 4. Refactor

- [x] 4.1 Remove duplication, keeping every test green

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm test:integration`, `pnpm build` and `pnpm openapi:check` (`pnpm test:container` only with a migration), including typecheck
- [x] 5.2 Run `openspec validate --all --strict`
- [x] 5.3 Write `docs/changes/add-order-tracking.md`, ADR-0017 and the two index rows (`citi-close-change`)
- [x] 5.4 After explicit user confirmation, archive the change; rerun `pnpm format:check` and `pnpm verify`; commit with `[task:S2-08]`
- [ ] 5.5 Run gate 2 in a new session (`/citi-gate2 S2-08`) and prepare the PR with the research plan
