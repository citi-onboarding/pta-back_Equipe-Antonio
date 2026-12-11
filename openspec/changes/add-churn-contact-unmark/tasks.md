## 1. SDD

- [x] 1.1 Specify the unmark route, its portfolio rule and the list rule in the `churn-risk-list` delta.

## 2. Red

- [x] 2.1 Write the integration tests T18 and T19, the access matrix row and the schema expectation, and see them fail in CI.

## 3. Green

- [x] 3.1 Add the additive migration and the Prisma fields for the cleared mark.
- [x] 3.2 Implement the unmark in storage, service and router, with Zod on the path and the response.
- [x] 3.3 Document the route in the OpenAPI registry and regenerate `openapi.json` with the script.

## 4. Refactor

- [x] 4.1 Keep the mark and the unmark on the same portfolio filter and problem body.

## 5. Consolidation

- [x] 5.1 Run the narrowest tests, `format:check`, and let CI run typecheck, lint, coverage, build, integration and `openspec validate --strict`.
- [ ] 5.2 Write `docs/changes/add-churn-contact-unmark.md` and archive the change after the manager confirms.
