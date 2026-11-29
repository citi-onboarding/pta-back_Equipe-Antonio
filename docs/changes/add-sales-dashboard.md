---
change_id: add-sales-dashboard
date: 2026-11-29
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [sales-dashboard, receivables, authorization]
related_adrs: [ADR-0008]
openspec_change: openspec/changes/archive/2026-11-29-add-sales-dashboard/
---

# Weekly revenue and overdue customers on the server (S1-16)

## Objective

Give the sales manager and finance the revenue of the last closed week with its comparison and breakdowns, and give each role the list of customers with overdue receivables it may see, so the Monday report stops being built by hand (PRD US-013, US-014).

## Change made

- **Recife calendar** (`src/shared/time/business-date.ts`): today's civil date at a fixed UTC−3, Monday-to-Sunday weeks, the last closed week, calendar-day differences and a strict `YYYY-MM-DD` check, all from an injected instant (ADR-0008). It extends the helper added by S1-18 (#11) and keeps its `todayInRecife`, `daysBetween` and `databaseDateToIsoDay`.
- **Module `sales-dashboard`:**
  - the query schema validates `weekStart` as a single real Monday date;
  - the service picks the week from the injected clock and refuses weeks that are open, or whose week or previous week starts before 2026-10-01 (earliest `weekStart` 2026-10-12);
  - the repository runs two parameterized queries. Revenue is aggregated by seller code and state for both weeks with an inner join to customers. Overdue rows are `paid_on IS NULL AND due_on < asOf`, and for a seller the same statement adds `customers.seller_code = (SELECT seller_code FROM users WHERE id = $id)`;
  - the router parses `request.query` without replacing it (Express 5), maps a refused week to 400 with a `reason` member (`open` or `not_covered`) and sends bodies through the shared `sendValidated` (`src/shared/http/send-validated.ts`, from S1-18), so a body outside its schema is a logged 500.
- **Composition:** `src/app/create-sales-dashboard-http.ts` builds the role guards (`MANAGER`/`FINANCE` for revenue, plus `SELLER` for overdue). `createApp` mounts the routes after the session middleware and accepts a `salesDashboard.now` clock override.
- **Contract:** `sales-dashboard.openapi.ts` is registered in `create-api-contract.ts`, and `openapi.json` was regenerated.
- **Decisions recorded** (Kaio, 2026-11-29, answering gate 1):
  - `seller` is `customers.seller_code` as copied from the ERP `vendedor` field, which holds the seller's name;
  - receivables without a local customer are left out of both routes;
  - the earliest `weekStart` is 2026-10-12.
- **Decisions of Antonio (reviewer and approver, 2026-11-29):**
  - ADR-0008 is accepted;
  - revenue by seller goes to the customer's current seller, so a portfolio transfer moves past revenue; attributing it through the seller history of ADR-0004 is a Sprint 2 task;
  - weeks before 2026-10-12 keep answering 400 for now. This is a flag to revisit when the historical load (F11) arrives; the `reason` member lets the web tell an open week from an uncovered one without reading the text.
- **PRD deviation:** US-013 says "current week"; the client decision of 2026-11-26 on the task card asks for the last closed week. Revenue goes to the customer's current seller, and the region is the state, provisionally.

## Resulting behavior

- `GET /api/v1/sales-dashboard/weekly-revenue` answers `MANAGER` and `FINANCE` with `week`, `previousWeek`, `totalCents`, `previousTotalCents`, `bySeller` and `byState`.
  - Each receivable issued from Monday to Sunday counts once, paid or not.
  - Breakdown entries are ordered by `totalCents` desc, then name. A week without receivables gives zeros and empty lists.
- Without `weekStart`, the week is the last one closed in Recife: at Sunday 22:00 in Recife (Monday 01:00 UTC) it is still the week before.
- `weekStart` answers 400 Problem Details when it is malformed, empty, repeated, non-existent, not a Monday, in an open or future week, or before 2026-10-12. The coverage refusal names 2026-10-12. An open or future week carries `reason: "open"`, and a week the ERP does not cover carries `reason: "not_covered"`; format errors carry no `reason`.
- `GET /api/v1/sales-dashboard/overdue-customers` answers `SELLER`, `MANAGER` and `FINANCE`.
  - It lists unpaid receivables due before today in Recife, whatever their ERP status, grouped by customer with `overdueCents`, `maxDaysOverdue` and each receivable's `daysOverdue`.
  - Customers are ordered by largest delay, then largest amount, then code.
- A seller sees only the customers whose seller code equals the one on their user record at request time. Without a seller code, the seller gets an empty list. Query parameters cannot choose a portfolio.
- `SELLER` and `ADMIN` get 403 on revenue, `ADMIN` gets 403 on overdue, and anonymous callers get 401.
- A database failure or a computed body outside the schema answers a generic 500 Problem Details. Request logs keep the path without the query string and no figures, names or tokens.

## Impact

- **API:** two new read routes under `/api/v1/sales-dashboard`; existing routes unchanged. The web dashboard (S1-17) and the manager's app (F16) can consume them.
- **Database:** read-only; no migration and no index.
- **Security:** RN-08 is enforced in the query; the session shape and the `auth` module are unchanged.
- **Shared code:** the `src/shared/time` helper from S1-18 gains week and civil-date functions, and its `todayInRecife` now uses the fixed offset of ADR-0008 with the same results.
- **Risks:**
  - a receivable whose customer is created in the ERP during a round stays hidden until the next round;
  - revenue follows the current seller, so a portfolio transfer moves past revenue;
  - there is no index on `issued_on` or `due_on`, which is fine at today's volume (about 300 receivables a month).
- **Observed outside scope:** `erp-sync` sends its responses with `schema.parse`, so a server-side mismatch there would surface as a 400 validation error. This change does not alter it.

## Validations executed

All validations ran on 2026-11-29 with Node 22.23.2 and Docker 29.4.0, at commit `85c8d7c`, after rebuilding the branch on `develop` `8564e45` (S1-18 squash-merged in #11):

- `pnpm format:check`: "All matched files use Prettier code style!".
- `pnpm verify` (exit 0):
  - typecheck and lint;
  - `Test Files  29 passed (29)`, `Tests  447 passed (447)`;
  - architecture `Tests  3 passed (3)`;
  - `spec:validate` "Totals: 8 passed, 0 failed (8 items)";
  - `openapi:check`;
  - `skills:check`.
- `pnpm test:coverage` (exit 0): `All files | 96.26 | 94.13 | 95.78 | 97.37`; `sales-dashboard | 97.5 | 92.59 | 100 | 98.68`.
- `pnpm build`: exit 0.
- `pnpm test:integration` (exit 0): `Test Files  11 passed (11)`, `Tests  211 passed (211)`.
- Before archiving, `pnpm exec openspec validate add-sales-dashboard --strict --no-interactive`: "Change 'add-sales-dashboard' is valid".
- Before the merge of S1-18, on the previous branch head `fd8af94` (S1-16 alone): `Tests  312 passed (312)` in `verify` and `Tests  140 passed (140)` in `test:integration`.
- Mutation checks, each restored afterwards:
  - without the portfolio filter, 5 portfolio tests fail;
  - with a zero Recife offset, 2 HTTP calendar tests fail;
  - with the seller branch disabled, the service scope test fails.
- `pnpm test:container`: not applicable, because no migration, Docker file or health check changed.
- Archive: archived on 2026-11-29 with Kaio's confirmation, before merge, as `2026-11-29-add-sales-dashboard`. It created `openspec/specs/sales-dashboard/spec.md` with 9 requirements and 40 scenarios.
- Review follow-up (2026-11-29): Red for the `reason` member `Tests  3 failed | 48 passed (51)` in the unit tests and `Tests  4 failed | 20 passed (24)` in the integration test, all by assertion; Green `Tests  86 passed (86)` and `Tests  24 passed (24)`; the shared `sendValidated` refactor reran the router tests green (`Tests  14 passed (14)`), with the error log of a body outside the contract asserted before and after. `pnpm exec openspec validate --specs --strict --no-interactive`: `Totals: 4 passed, 0 failed (4 items)`.

## Related artifacts

- Proposal: `openspec/changes/archive/2026-11-29-add-sales-dashboard/proposal.md`
- Specification (delta): `openspec/changes/archive/2026-11-29-add-sales-dashboard/specs/sales-dashboard/spec.md`
- Main specification after archive: `openspec/specs/sales-dashboard/spec.md`
- Design: `openspec/changes/archive/2026-11-29-add-sales-dashboard/design.md`
- Tasks: `openspec/changes/archive/2026-11-29-add-sales-dashboard/tasks.md`
- ADR: [ADR-0008](../adr/0008-recife-business-calendar.md)

## Usage

- `GET /api/v1/sales-dashboard/weekly-revenue` or `GET /api/v1/sales-dashboard/weekly-revenue?weekStart=2026-11-23` with `Authorization: Bearer <token>` of a manager or finance user.
- `GET /api/v1/sales-dashboard/overdue-customers` with the token of a seller, manager or finance user.
- Amounts are integer cents; the screens show reais (RN-13).

## Implementation notes

- Seller codes are compared exactly as stored, without case or accent normalization, so a seller account must carry the ERP `vendedor` value verbatim (as the S1-06 seed does).
- The coverage start (2026-10-01) and the earliest week (2026-10-12) are constants in the service; the historical load (F11) can move them in its own change.
- Ties beyond the card's ordering keys use name or code ascending in code-point order, so the order does not depend on the server locale.
