## 1. SDD

- [x] 1.1 Validate the change with `openspec validate add-user-list --strict`

## 2. Red

- [x] 2.1 Write `users.router.test.ts` (empty list, unusual values, extra keys, 403, 401, 500) and `users.openapi.test.ts`
- [x] 2.2 Write `users-access.integration.test.ts` (order, no credentials, 403, 401, role change, logs)
- [x] 2.3 Run both and confirm they fail

## 3. Green

- [x] 3.1 Add schemas, router, repository and OpenAPI registration in `src/modules/users`
- [x] 3.2 Mount the route in `create-app.ts`, register it in `create-api-contract.ts` and regenerate `openapi.json`
- [x] 3.3 Run the unit and integration tests

## 4. Refactor

- [x] 4.1 Simplify without behavior change and rerun the tests

## 5. Consolidation

- [x] 5.1 Run `format:check`, `verify` (includes typecheck), `test:coverage`, `build`, `test:integration` and strict OpenSpec validation
- [x] 5.2 Write `docs/changes/add-user-list.md`
- [x] 5.3 Record the contract line in `context/projeto.md`
- [x] 5.4 Archive after explicit confirmation
