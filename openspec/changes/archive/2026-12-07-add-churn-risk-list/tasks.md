## 1. SDD

- [x] 1.1 Proposal, specification delta, design and tasks
- [x] 1.2 `openspec validate add-churn-risk-list --strict`

## 2. Preparatory refactor (existing tests stay green)

- [x] 2.1 Move the billed-receivables union and the exact-integer conversion to `src/shared/database/` with the sales dashboard tests unchanged

## 3. Migration and schema

- [x] 3.1 Red: the developer writes the schema integration test (T01)
- [x] 3.2 Green: migration with `CREATE TABLE` only, Prisma models and client
- [x] 3.3 Refactor and rerun

## 4. Import

- [x] 4.1 Red: the developer writes parsing, use case, command and replacement tests (T11, T12, T13, T15), checking once that the concurrency test fails without the table lock
- [x] 4.2 Green: import parsing and use case, repository replacement, command, script and `churn:import`
- [x] 4.3 Refactor and rerun

## 5. List and days rule

- [x] 5.1 Red: the developer writes service unit tests and list integration tests (T02, T03, T04, T05, T14, T17)
- [x] 5.2 Green: schemas, list read, service, router and composition
- [x] 5.3 Refactor and rerun

## 6. Roles and portfolio

- [x] 6.1 Red: the developer writes access and failure tests (T06, T08, T09)
- [x] 6.2 Green: role guard, portfolio condition and guarded repository errors
- [x] 6.3 Refactor and rerun

## 7. Contact made

- [x] 7.1 Red: the developer writes contact and router unit tests (T07, T10)
- [x] 7.2 Green: contact route and single-statement insert
- [x] 7.3 Refactor and rerun

## 8. Contract

- [x] 8.1 Red: the developer writes the API contract test (T16)
- [x] 8.2 Green: OpenAPI registration and `pnpm openapi:generate`
- [x] 8.3 Refactor and rerun

## 9. Consolidation

- [x] 9.1 ADR, privacy inventory row, change summary, indexes and the shared context line
- [x] 9.2 `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm test:integration`, `pnpm build`, `pnpm test:container`, schema drift check
