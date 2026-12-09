## 1. SDD

- [x] 1.1 Validate the return, delivery, detail and approval delta specs before implementation.

## 2. TDD by block

Wait for explicit confirmation before each phase. Record the narrow command and its actual result at each phase.

| Block | Red                                                                                                  | Green                                                    | Refactor                                    |
| ----- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------- |
| A     | T11: credit position and approval boundary unit tests                                                | Implement the pure integer functions                     | Review reuse and run the same tests         |
| B     | Confirm existing submission and queue transit scenarios as the extraction baseline                   | Extract the shared query and preserve both billing rules | Verify the original suites stay green       |
| C     | T09, T10, T15, T18: detail and eligibility tests. Complete T10 when the return endpoint is available | Implement live/synchronized credit and permission hints  | Review reuse and run the same tests         |
| D     | T14: queue credit and ceiling figures                                                                | Add the queue fields and response validation             | Review reuse and run the same tests         |
| E     | T12, T13: approval boundary and committed sibling order                                              | Add the synchronized pre-check and locked live recheck   | Review reuse and run the same tests         |
| F     | T01–T08 and T17: return, ERP confirmation, access, audit and races; complete T10                     | Add the return use case, transaction and validated route | Review reuse and run the same tests         |
| G     | T16: check runtime and published contract                                                            | Complete the schemas and regenerate OpenAPI              | Check generated contract and relevant tests |

- [x] 2.1 Write the block A tests from the exact boundary scenario, confirm the expected Red failure, implement the pure functions, and verify Green and Refactor.
  - Red (confirmed): `corepack pnpm exec vitest run src/shared/credit/credit.test.ts` on Node.js 22.23.5 returned exit 1. Vitest reported `Tests  9 failed | 11 passed (20)`. The new assertions received undefined because the two planned exports were missing.
  - Green (confirmed): `corepack pnpm exec vitest run src/shared/credit/credit.test.ts` on Node.js 22.23.5 returned exit 0. Vitest reported `Tests  20 passed (20)`.
  - Refactor (confirmed): `corepack pnpm exec vitest run src/shared/credit/credit.test.ts` returned exit 0 with `Tests  20 passed (20)`. The targeted Prettier check and `git diff --check` also passed.
- [x] 2.2 Complete block B.
  - Red baseline (confirmed): `corepack pnpm exec vitest run --config vitest.integration.config.ts src/modules/orders/orders-send.integration.test.ts src/modules/orders/orders-approval.integration.test.ts` with Node.js 22.23.5 and `ERP_ORDER_WRITES=off` returned exit 0. Vitest reported `Test Files  2 passed (2)` and `Tests  148 passed (148)`.
  - Green (confirmed): the same integration command returned exit 0 after the query extraction. Vitest reported `Test Files  2 passed (2)` and `Tests  148 passed (148)`.
  - Refactor (confirmed): the same integration command returned exit 0 with `Test Files  2 passed (2)` and `Tests  148 passed (148)`. Targeted Prettier and `git diff --check` passed.
- [x] 2.3 Complete block C (T10 remains with block F).
  - Red (confirmed): `corepack pnpm exec vitest run --config vitest.integration.config.ts src/modules/orders/orders.integration.test.ts -t 'credit and return eligibility'` returned exit 1 with `Tests  12 failed | 110 skipped (122)`. Expected assertions failed on credit figures and missing source or return eligibility. T10 remains scheduled with the return route.
  - Green (confirmed): the Red command returned exit 0 with `Tests  12 passed | 110 skipped (122)`. Running the full orders integration file returned `Tests  122 passed (122)`; the service and router unit files returned `Tests  295 passed (295)`; `corepack pnpm typecheck` passed.
  - Refactor (confirmed): the order service and router unit suites returned `Tests  295 passed (295)`, and the full orders integration file returned `Tests  122 passed (122)`. Typecheck and `git diff --check` passed.
- [x] 2.4 Complete block D.
  - Red (confirmed): `corepack pnpm exec vitest run --config vitest.integration.config.ts src/modules/orders/orders-approval.integration.test.ts -t 'finance queue approval ceiling figures'` returned exit 1. Vitest reported `Tests  1 failed | 104 skipped (105)` because the result lacked the limit, basis points and approval ceiling decision.
  - Green (confirmed): the focused T14 command returned exit 0 with `Tests  1 passed | 104 skipped (105)`. `corepack pnpm typecheck` and `git diff --check` passed.
  - Refactor (confirmed): `corepack pnpm exec vitest run --config vitest.integration.config.ts src/modules/orders/orders-approval.integration.test.ts` returned exit 0 with `Tests  105 passed (105)`. Targeted Prettier and `git diff --check` passed.
- [x] 2.5 Complete block E.
  - Red (confirmed): `corepack pnpm exec vitest run --config vitest.integration.config.ts src/modules/orders/orders-approval.integration.test.ts -t 'enforcing the approval ceiling'` returned exit 1 with `Tests  3 failed | 1 passed | 105 skipped (109)`. The three ceiling conflicts returned 200 instead of 409; the exact-20% scenario passed.
  - Green (confirmed): the focused ceiling command returned exit 0 with `Tests  4 passed | 105 skipped (109)`. The full approval integration file returned `Tests  109 passed (109)`; the order service and router unit suites returned `Tests  295 passed (295)`. Typecheck, targeted ESLint, and `git diff --check` passed.
  - Refactor (confirmed): `corepack pnpm exec vitest run --config vitest.integration.config.ts src/modules/orders/orders-approval.integration.test.ts` returned exit 0 with `Tests  109 passed (109)`. Typecheck and `git diff --check` passed.
- [x] 2.6 Complete block F.
  - Red (confirmed): `corepack pnpm exec vitest run --config vitest.integration.config.ts src/modules/orders/orders-return.integration.test.ts` returned exit 1 with `Tests  13 failed (13)`. The new API assertions received 404 because the return route does not exist yet.
  - Green (confirmed): the return integration command returned exit 0 with `Tests  13 passed (13)`, including the credit release (T10) for the order detail and the queue. Typecheck and the order service/router unit suites passed.
  - Refactor (confirmed): `corepack pnpm exec vitest run --config vitest.integration.config.ts src/modules/orders/orders-return.integration.test.ts src/modules/orders/orders-send.integration.test.ts` returned exit 0 with `Tests  57 passed (57)`. `git diff --check` passed.
- [x] 2.7 Complete block G.

  - Red (confirmed): `corepack pnpm exec vitest run src/modules/orders/orders.openapi.test.ts` returned exit 1 with `Tests  1 failed | 28 passed (29)` because back-to-draft was missing from the generated document.

  - Green (confirmed): `corepack pnpm exec vitest run src/modules/orders/orders.openapi.test.ts` returned exit 0 with `Tests  29 passed (29)`. `corepack pnpm openapi:generate`, `corepack pnpm openapi:check`, and `git diff --check` passed.

  - Refactor (confirmed): `corepack pnpm exec vitest run src/modules/orders/orders.openapi.test.ts` returned exit 0 with `Tests  29 passed (29)`. `corepack pnpm openapi:check` and `git diff --check` passed.

## 3. Consolidation

- [x] 3.1 Run the targeted unit and integration tests, regenerate and check OpenAPI, and run formatting, verification, coverage, integration and build. Verification includes typecheck and strict OpenSpec validation.
- [x] 3.2 Verify scope, document the implemented change and evaluate the approval ADR.
- [ ] 3.3 Obtain Gate 2 on the final commit and prepare the pull request with the approved research plan and recorded verification (V01). Track CI and Antonio's review (V02).

### Gate 2 follow-up

- [x] 3.4 Cover the race between an in-flight approval and a new forwarding in Red, fence the approval by its forwarding revision in Green, and rerun verification after Refactor.
  - Red (confirmed): `pnpm exec vitest run --config vitest.integration.config.ts src/modules/orders/orders-approval.integration.test.ts --hookTimeout 240000 -t 'does not approve a newly forwarded revision'` returned exit 1 with `Tests  1 failed | 109 skipped (110)`. The old approval returned 200 instead of the required 409. A prior run reached the PostgreSQL setup timeout and did not execute the test.
  - Green (confirmed): the same focused integration test returned `Tests  1 passed | 109 skipped (110)`. Typecheck passed and the order service suite returned `Tests  155 passed (155)`.
  - Refactor (confirmed): the focused unit command returned `Tests  349 passed (349)`; the four focused integration files returned `Tests  289 passed (289)` with the PostgreSQL setup timeout raised to 240 seconds. Final verification ran on Node.js 22.23.5.

### Antonio's review correction (plan 05, 2026-12-09)

- 59.1: the approval ceiling ADR was renumbered to ADR-0033 and added to the ADR and change indexes.
- 59.2 Red: `orders.integration.test.ts` "answers the item replacement with the same credit as the detail, counting orders in transit (59.2)" failed (`availableCents` 1700000 instead of 1999000). Green: item writes, draft creation and document fills use the detail's synchronized reading; the test passed and the two `createDraft` unit tests now drive `readOrderCredit`.
- 59.3 Red: in "ERP reads of the detail, at most one per customer per minute (59.3)", the 30-second case read the customer twice and the kept failure read it again. Green: a per-customer memory of 60 seconds in the detail only; the five tests passed, including submission and approval reading the ERP again.
- Flaky test fixed: the fake ERP now aborts a hung read on the caller's signal; "falls back safely after an ERP customer failure: deadline" failed 2 of 3 runs before and passed 5 of 5 after.
- 59.4 Red: with `orderBy: { id: "asc" }` in `readWaitingFinanceOrders`, `orders-return.integration.test.ts` "counts notices and the queue from the latest forwarding after a return and a new forwarding (59.4)" failed; with the original `desc` it passed. No production code changed.
- 59.5: the ceiling uses `approvalCeilingBasisPoints`; `credit.test.ts` stayed `20 passed (20)`.

### PR review correction: zero credit limit

- Red: `vitest run src/shared/credit/credit.test.ts` failed two assertions for zero excess with a non-positive limit (`2 failed | 18 passed`).
- Green: after requiring a positive limit, the same file passed `20 passed (20)`. OpenAPI was regenerated from the updated schema; `tsc --noEmit`, the OpenAPI check, strict OpenSpec validation (`26 passed, 0 failed`), targeted Prettier and `git diff --check` passed. These local commands used Node.js 26 because Node.js 22 and pnpm were unavailable in the review checkout; the focused test and generated contract checks completed successfully.
