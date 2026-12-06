## 1. SDD

- [x] 1.1 Validate the change with `openspec validate finance-credit-approval --strict`

## 2. Forward (T01-T04)

- [x] 2.1 Red: developer writes the failing tests for forwarding, its inputs, authorization, other statuses and concurrency
- [x] 2.2 Green: schemas, use case, conditional transition and route
- [x] 2.3 Refactor: no change needed in this cycle; run the tests

## 3. Finance queue (T05-T07)

- [x] 3.1 Red: developer writes the failing tests for figures, ordering, statuses and roles, including the mounted route
- [x] 3.2 Green: queue read, schema, router and composition in the application
- [x] 3.3 Refactor and run the tests

## 4. Reject (T17)

- [x] 4.1 Red: developer writes the failing tests for rejection, its inputs, other statuses and atomicity
- [x] 4.2 Green: use case, transition and route
- [x] 4.3 Refactor and run the tests

## 5. Approve (T08-T16)

- [x] 5.1 Red: developer writes the failing tests for delivery, inputs, eligibility, transfer, failures, concurrency and customer serialization, moving the coverage of the removed approved send
- [x] 5.2 Green: approval transaction, use case, route and limiter
- [x] 5.3 Green: remove `sendApprovedOrder`, the `approved` claim source and `order-not-approved`
- [x] 5.4 Refactor and run the tests

## 6. Contract and privacy (T18)

- [x] 6.1 Red: developer writes the failing tests for the generated contract and for logs and error bodies
- [x] 6.2 Green: OpenAPI descriptions and `pnpm openapi:generate`
- [x] 6.3 Refactor and run the tests

## 7. Consolidation

- [x] 7.1 Run `pnpm format:check`, `pnpm verify` (typecheck included), `pnpm test:coverage`, `pnpm test:integration` and `pnpm build`
- [x] 7.2 Run `openspec validate finance-credit-approval --strict`
- [x] 7.3 Write `docs/changes/finance-credit-approval.md`, the ADR and its index row
- [x] 7.4 Add the final contract line to the workspace `context/projeto.md`
- [x] 7.5 Archive the change after explicit user confirmation
