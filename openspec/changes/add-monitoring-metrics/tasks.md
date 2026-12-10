## 1. SDD

- [x] 1.1 Write proposal, design (source inventory), the `monitoring-metrics` spec and the `erp-sync` delta
- [x] 1.2 Validate the change with `openspec validate add-monitoring-metrics --strict`

## 2. Block (a): period and service math (T03 unit, T10, T14 default period)

- [x] 2.1 Red: the developer writes the failing service tests (months, coverage, share, reason precedence, null blocks before `measuredSince`) and router tests (roles, invalid periods)
- [x] 2.2 Green: schemas, pure service and router with `requireRole("MANAGER")`
- [x] 2.3 Refactor and rerun the narrow tests

## 3. Block (b): repository queries for orders, credit and contacts (T01, T02, T04, T05, T08, T09, T14)

- [x] 3.1 Red: the developer writes the failing repository/HTTP integration tests
- [x] 3.2 Green: read-only repository and composition in `src/app`
- [x] 3.3 Refactor and rerun

## 4. Block (c): migration and triage corrections (T06, T07)

- [x] 4.1 Red: the developer writes the failing integration tests for PDF order corrections and `corrected_fields`
- [x] 4.2 Green: additive migration, schema, confirmation count and the triage queries
- [x] 4.3 Refactor and rerun

## 5. Block (d): ERP order counter (T11, T12)

- [x] 5.1 Red: the developer writes the failing client, service and integration tests with the fake ERP
- [x] 5.2 Green: `readOrdersPage`, counter step and its state
- [x] 5.3 Refactor and rerun; document the extra reads in `docs/erp-sync-operations.md`

## 6. Block (e): OpenAPI (T13)

- [x] 6.1 Red: the developer writes the failing OpenAPI test
- [x] 6.2 Green: register the route and regenerate `openapi.json`
- [x] 6.3 Refactor and rerun

## 7. Consolidation

- [ ] 7.1 Run format:check, verify, test:coverage, build, test:integration and test:container (last)
- [x] 7.2 Typecheck and `openspec validate --strict` pass
- [x] 7.3 Write `docs/changes/add-monitoring-metrics.md` and evaluate the ADR for the ERP counter
- [ ] 7.4 Gate 2 review and PR description

## 8. Gate 2 corrections (P1 composition, P2 round result, last page, page boundary)

- [x] 8.1 Red: production composition runs the counter; the count never changes the round result; the position stays on the page of the last counted order; the order check crosses the page boundary
- [x] 8.2 Green: pass `orderCount` in `createErpSyncRound`; decide the outcome before the step with its own deadline and a `storage_error` skip; position and cross-page order; update spec and design; document the manual recovery
- [x] 8.3 Refactor and rerun

## 9. Review follow-up (Antonio, 2026-12-09)

- [x] 9.1 Pass the harness clock to the ERP client in the order count tests and pin the wall clock to 2030, so the tests no longer depend on the time of day (60.1)
- [x] 9.2 State in the contract, spec, design and change summary that `blockedOrders` counts only blocks by the credit limit alone; add the T04 scenario of a block that keeps the draft (60.2)
- [x] 9.3 Index the change in `docs/changes/README.md`, keep ADR-0032 and state the 30-minute round cadence of the order count (60.3)
