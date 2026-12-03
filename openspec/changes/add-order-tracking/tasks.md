## 1. SDD

- [ ] 1.1 Review proposal, design and spec deltas against `prompts/S2-08.md`; run `openspec validate add-order-tracking --strict`
- [ ] 1.2 Confirm the plan with the user before the first Red

## 2. Red (developer writes the failing tests first, one slice at a time)

- [ ] 2.1 Schemas and contract tests (T15)
- [ ] 2.2 List tests (T01, T02, T03, T04, T08, T09, T10, T12)
- [ ] 2.3 Detail visibility and transfer tests, replacing the assertions of the old 403 read rule (T05, T06, T07, T13, T16)
- [ ] 2.4 History test (T11)
- [ ] 2.5 Safe failure test (T14)

## 3. Green

- [ ] 3.1 Add the query, list and detail schemas and register the routes in the OpenAPI module
- [ ] 3.2 Implement the visibility scope and the list (service, repository, router)
- [ ] 3.3 Implement the detail with visibility and nullable credit
- [ ] 3.4 Add the history to the detail
- [ ] 3.5 Regenerate `openapi.json`
- [ ] 3.6 Measure the list queries with 10,000 synthetic orders in a throwaway container, record both plans in `design.md` and add the index migration only above 50 ms

## 4. Refactor

- [ ] 4.1 Remove duplication, keeping every test green

## 5. Consolidation

- [ ] 5.1 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm test:integration`, `pnpm build` and `pnpm openapi:check` (`pnpm test:container` only with a migration), including typecheck
- [ ] 5.2 Run `openspec validate --all --strict`
- [ ] 5.3 Write `docs/changes/add-order-tracking.md`, ADR-0017 and the two index rows (`citi-close-change`)
- [ ] 5.4 After explicit user confirmation, archive the change; rerun `pnpm format:check` and `pnpm verify`; commit with `[task:S2-08]`
- [ ] 5.5 Run gate 2 in a new session (`/citi-gate2 S2-08`) and prepare the PR with the research plan
