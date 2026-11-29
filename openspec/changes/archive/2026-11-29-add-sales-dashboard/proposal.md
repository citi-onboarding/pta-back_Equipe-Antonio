## Why

Fernanda, the sales manager, spends about four hours every Monday building the weekly revenue report by hand, and nobody has a single list of customers with overdue receivables (PRD US-013, US-014). The ERP receivables are already copied to the portal database (S1-05), so the API can now compute both views on the server and let the web dashboard (S1-17) and the manager's app (F16) consume real numbers.

## What Changes

- New authenticated read route `GET /api/v1/sales-dashboard/weekly-revenue` for `MANAGER` and `FINANCE`. It returns the revenue of the last fully closed Monday–Sunday week in Recife time (or of another closed week chosen with `weekStart`), the previous week, and breakdowns by seller and by state, in integer cents.
- New authenticated read route `GET /api/v1/sales-dashboard/overdue-customers` for `SELLER` (own portfolio only), `MANAGER` and `FINANCE`. It lists customers with receivables that are past due on Recife's calendar and unpaid, with each overdue receivable and its days overdue.
- A shared business-calendar helper that gives today's civil date and week boundaries in Recife (fixed UTC−3) from an injected clock.
- Generated `openapi.json` gains both operations, their query parameter, responses and Problem Details errors.
- Decisions recorded for this change (Kaio, 29/11/2026, answering the Gate 1 review):
  - `seller` is the customer's `seller_code` exactly as copied from the ERP `vendedor` field, which holds the seller's name (for example `Juliana Freitas`).
  - Receivables whose customer is not in the local customer copy are left out of both routes until synchronization brings the customer.
  - `weekStart` is rejected when the chosen week or its previous week starts before 01/10/2026, the first day of ERP receivables; the earliest accepted value is `2026-10-12`.
- Deliberate deviation from the PRD: US-013 says "current week"; the client decision of 26/11/2026 recorded on the task card asks for the last fully closed week. Revenue is attributed provisionally to the customer's current seller, and the region is the state (UF).

Non-goals: revenue from orders or items, monthly revenue (F15), historical spreadsheet load (F11), churn (F26–F28), collection workflow, web (S1-17) and app (F16) screens, a seller filter parameter, pagination, new tables or migrations, and changes to the session to carry the seller code.

## Capabilities

### New Capabilities

- `sales-dashboard`: weekly revenue of closed weeks with comparison, seller and state breakdowns, and the overdue-customers list, with role and portfolio access rules and the Recife business calendar.

### Modified Capabilities

None.

## Impact

- **API:** two new `GET` operations under `/api/v1/sales-dashboard`, mounted behind session authentication; existing routes unchanged. `openapi.json` is regenerated.
- **Database:** read-only queries over `receivables`, `customers` and `users`; no migration.
- **Security:** high risk for RN-08. Role checks happen on the server for each route; the seller portfolio filter is applied in the database query using the seller code read from the authenticated user's record, never from a request parameter. A seller without a seller code receives an empty list.
- **Observability:** no new logs with financial or personal data; database failures surface as the existing safe Problem Details 500.
- **Documentation:** `docs/changes/add-sales-dashboard.md` from the template; ADR evaluated at closing.
- **Business:** the manager and finance read the weekly numbers without manual consolidation; sellers see their own overdue customers.
