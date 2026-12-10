## 1. SDD

- [x] 1.1 Write proposal and the `sales-dashboard` spec delta
- [x] 1.2 Validate with `openspec validate add-weekly-revenue-seller-state --strict`

## 2. Red

- [x] 2.1 Service tests: crossing adds up to the other cuts, zero-week entries, ordering and ties, empty week
- [x] 2.2 Schema, router and HTTP integration tests with two sellers and two states

## 3. Green

- [x] 3.1 Schema field, service breakdown by seller and state, router pass-through
- [x] 3.2 Regenerate `openapi.json`

## 4. Refactor and gates

- [x] 4.1 Refactor and rerun the narrow tests
- [x] 4.2 `format:check`, `verify`, `test:coverage`, `build`, `test:integration`
- [x] 4.3 Write `docs/changes/add-weekly-revenue-seller-state.md`
