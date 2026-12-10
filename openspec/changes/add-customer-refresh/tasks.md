## 1. SDD

- [ ] 1.1 Confirm that Antonio read the approved prompt (high risk), including the two RN-15 departures
- [x] 1.2 Validate this change with `openspec validate --strict`

## 2. Red (the developer writes the failing tests, one slice at a time)

- [x] 2.1 Slot and usage limit (T06)
- [x] 2.2 Authorization (T03)
- [x] 2.3 Happy path (T01, T12)
- [x] 2.4 Failures (T04, T05, T07, T11, T13, T14)
- [x] 2.5 Synchronization coordination (T08, T09, T10, T16, T17, T18)
- [x] 2.6 Remaining failures (T19, T20)
- [x] 2.7 `dataAsOf` and published contract (T02, T15); add the field to existing record tests without weakening them

## 3. Green

- [x] 3.1 Migration `add_customer_refreshes`, Prisma client and slot repository
- [x] 3.2 Refresh composition, router and mounting in `create-app.ts`
- [x] 3.3 `dataAsOf`, schemas, OpenAPI path and regenerated `openapi.json`

## 4. Refactor

- [x] 4.1 Refactor with the tests green

## 4b. Review corrections

- [x] 4b.1 Record the ERP's wait after a 429 on a refresh as the sync cooldown, capped at 5 minutes (T21)

## 5. Consolidation

- [x] 5.1 ERP contract and sync operations docs, ADR, `docs/changes/add-customer-refresh.md`
- [x] 5.2 Run `format:check`, `verify` (typecheck and strict OpenSpec validation), `test:coverage`, `test:integration`, `test:container`, `build`
