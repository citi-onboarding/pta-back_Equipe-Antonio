## 1. SDD and setup

- [x] 1.1 Re-read AGENTS.md, customers module, `business-date.ts`, ADR-0008, seed files and `start-postgres.ts`; confirm `origin/develop` is still `474b52c`
- [x] 1.2 Confirm the spec scenarios cover test table T01–T20; update the spec first if an edge case is missing

## 2. Red — write the failing tests (one cycle per group, confirmation between phases)

- [x] 2.1 `addDays` export tests and the pure situation function tests (T01–T07, T09 situation part)
- [x] 2.2 Service tests with fake clock and fake repository (T08, T10)
- [x] 2.3 `CONTRACT_NOTICE_WARNING_DAYS` env tests and fix hand-written `Environment` literals in `create-app.test.ts` (T09)
- [x] 2.4 Migration/schema integration test (T14)
- [x] 2.5 Router, repository and access tests (T11, T12, T13) and OpenAPI test (T15)
- [x] 2.6 Seed builder, seed and no-real-data tests (T18, T19, T20)
- [x] 2.7 Import schema, command and integration tests with synthetic fixtures (T16, T17)

## 3. Green — minimal implementation

- [x] 3.1 Export `addDays`; implement the pure function and the service in `contracts.service.ts`
- [x] 3.2 Add the env variable and `.env.example` line
- [x] 3.3 Add `Contract` model and the `add_contracts` migration (created against a scratch Postgres, with the three CHECK constraints, sorted after `20261201001034_add_orders`); run `db:generate`
- [x] 3.4 Implement repository, schemas, router and OpenAPI registration; wire in `create-app.ts` and `create-api-contract.ts`; run `openapi:generate`
- [x] 3.5 Fix `TRUNCATE` in `sales-dashboard.repository.integration.test.ts`
- [x] 3.6 Implement `seed-contracts.ts`, extend `seed.ts`
- [x] 3.7 Implement `contracts.import.ts`, `run-import-contracts-command.ts`, `scripts/import-contracts.ts` and the `import:contracts` package script

## 4. Refactor

- [x] 4.1 Remove duplication and re-run the narrowest tests; keep behavior unchanged

## 5. Consolidation

- [x] 5.1 Run `format:check`, `verify`, `test:coverage`, `build`, `test:integration`, `test:container`, typecheck and `openspec validate --all --strict --no-interactive`
- [x] 5.2 Check `git check-ignore -v analysis/data/contracts.json` and search the diff for real-data patterns
- [x] 5.3 Write `docs/changes/add-contract-deadlines.md` and ADR-0013 (state D-ENDS-ON) with `citi-close-change`
- [x] 5.4 Archive only after explicit user confirmation
