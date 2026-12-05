## 1. SDD

- [x] 1.1 With the user's explicit confirmation of the calls and the customer, probe the team ERP (P1 same key and content, P2 same key with other content, P3 422 then valid content) with a script outside the repository; record order numbers, status codes, body shapes, listing order and page count, cold start time and any new title.
- [x] 1.2 Reconcile the specs and design with the probe findings; stop and report if the replay creates a second order or the 422 burns the key.

## 2. Red (developer writes the failing tests first, one confirmed cycle at a time)

- [x] 2.1 ERP client tests: order request shape and single attempt, outcome classification, success validation, 422 extraction, order search and its conclusiveness (T03, T05, T06, T07, T08, T17, T20).
- [x] 2.2 PostgreSQL tests for the claim, take-over, fenced outcome writes and ERP values (T11, T12, T13, T14, T15, T19).
- [x] 2.3 Sender tests: reconcile-first rule, outcomes, search failures, logs (T05, T06, T08, T10, T18).
- [x] 2.4 Use case and HTTP tests for submit and retry: final outcome, concurrency, authorization, limit (T01, T02, T04, T07, T09, T11, T16, T17).
- [x] 2.5 Composition and OpenAPI tests (T20, T21).

## 3. Green

- [x] 3.1 Implement the ERP order write and search.
- [x] 3.2 Implement the claim, send snapshot and outcome writes.
- [x] 3.3 Implement the sender.
- [x] 3.4 Implement submit outcome mapping, retry, approved send and the routes.
- [x] 3.5 Compose the real sender in the app, publish the contract and regenerate `openapi.json`.

## 4. Refactor

- [x] 4.1 Refactor each cycle with the targeted tests green; run the concurrency tests (T02, T11, T12) at least three times in a row.

## 5. Consolidation

- [x] 5.1 Write the ADR and its index row, the order section of `docs/erp-api-contract.md` with the probe findings and the `.env.example` comment.
- [x] 5.2 Run format check, verify (including typecheck), coverage, PostgreSQL integration, build and `openspec validate send-orders-to-erp --strict`.
- [x] 5.3 Write `docs/changes/send-orders-to-erp.md`.
- [x] 5.4 Archive only after explicit user confirmation, then run gate 2 in a new session and prepare the PR.

## 6. Review corrections (2026-12-05)

- [x] 6.1 D64: `ERP_ORDER_WRITES` switch, startup log, `.env.example` and operation guide.
- [x] 6.2 D65: 30-second wait before a retry from SEND_ERROR, in the use case and in the conditional claim; probe of two simultaneous posts in the team ERP.
- [x] 6.3 D68: the retry reads the customer and titles from the ERP again.
- [x] 6.4 D67 and 8.2: `valuesChanged` in the 200 answer and `erpOrderNumber` in the order detail.
- [x] 6.5 8.4 to 8.7 and the reviewer additions: take-over note, `order-not-approved`, 502/503/504 adoption end to end, tolerant listing rows with a synthetic sample, `ORDER_ERP_ACCEPTED_UNTRACKED`.
