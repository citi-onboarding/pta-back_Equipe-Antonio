## Why

Today a seller phones Finance to learn whether a customer may buy and how much credit is left. The portal already holds a synchronized copy of customers and receivables (`erp-sync`), but nothing reads it for people. Task S1-18 (US-004, feature F04) adds the server side of customer search and the customer record, so the web screens (S1-19) and the later order features (F05 order building, F06 credit validation) can rely on one tested source for the credit limit and the "can this customer get a new order" decision.

## What Changes

- Add `GET /api/v1/customers?search=` for the roles SELLER, MANAGER and FINANCE: find customers by part of the company name or of the ERP code, ignoring case and accents, or by the CNPJ digits, with or without the CNPJ punctuation, with at most 20 results in alphabetical order.
- Add `GET /api/v1/customers/:code` for the same roles: the customer record with status, segment, city, state, seller, credit limit, open amount, overdue amount and available credit (RN-01), all in cents (RN-13), plus the overdue receivables with amount, due date and days overdue.
- The record states whether a new order is allowed and, when it is not, every applicable reason: overdue receivable, customer blocked, customer inactive (RN-02 and the kickoff rule of 2026-11-25).
- A seller finds and opens only customers whose seller code equals their own (RN-08); another seller's customer is a 403 on the record and is absent from the search. ADMIN receives 403 on both routes.
- Overdue and open amounts are computed from due dates and the paid date, never from the stale ERP receivable status, using today's date in Recife.
- Add a shared date helper (`src/shared/time/business-date.ts`) for the Recife calendar day, whole-day differences and database-date conversion. S1-16 should reuse it.
- Regenerate `openapi.json` with both new paths.

Defaults that stay until Finance answers (recorded as the current behavior, so a later decision is a spec change):

- The credit figures use only the receivables the ERP lists (titles issued since 2026-10-01).
- An overdue receivable does not change the customer's status; it only makes a new order unavailable.

## Capabilities

### New Capabilities

- `customer-lookup`: search the customers visible to the caller, open one customer's record with credit figures and overdue receivables, and decide whether a new order is allowed, with a seller limited to their own portfolio.

### Modified Capabilities

None. `erp-sync` keeps its behavior; this change only reads what it stores.

## Impact

- **API**: two new read-only routes under `/api/v1/customers`, behind the existing session authentication and role guard. Additive: no existing path or schema changes. S1-19 consumes the shape fixed here, so changing the field names or formats after merge breaks the web.
- **Business**: the record exposes RN-01 (available credit), RN-02 (only Active customers can order), RN-08 (seller portfolio) and RN-13 (cents). Comparing an order total with the available credit (RN-03) is not part of this change.
- **Security and privacy**: the data is personal or commercial (company name, CNPJ that can belong to a sole trader, city, credit limit, receivables). Access is decided on the server on every request from the session user's current seller code. The search text is validated with Zod and never concatenated into SQL; `%` and `_` are plain text. The module logs nothing, so no search text, CNPJ or company name reaches a log. Error bodies carry fixed generic text and no customer data. The risk level is high because the change decides portfolio visibility, credit and order blocking.
- **Database**: no migration, no schema change, no new index, no new extension. The base has about 120 customers and few receivables per customer.
- **Observability**: no new log lines by design.
- **ERP**: the ERP is never called; the record reflects the last synchronization (RN-14, RN-15).
- **Documentation**: new OpenSpec capability, `docs/changes/add-customer-lookup.md` with its index row, regenerated `openapi.json`, and an ADR decision at close (ADR-0007 only if the credit and new-order computation is judged cross-cutting).
- **Dependencies**: none added. `src/modules/auth` and `src/modules/erp-sync` are not modified.

### Non-goals

- The ERP "Atualizar" button and any ERP call (US-003, Sprint 2).
- Churn risk on the record (F28), orders and order history, building or sending orders (F05 to F07), and comparing an order total with the available credit (RN-03, F06).
- The screens (S1-19) and any change to the web or mobile repositories.
- Finance's pending decisions (titles issued before 2026-10-01, reversals).
- Former sellers keeping visibility of customers they served (ADR-0004). Antonio (`AntonioNetoG`), the project manager, deferred it to a Sprint 2 task on 2026-11-29.
- A migration, an index, a Postgres extension, a dependency or an environment variable.
- Pagination or a configurable page size for the search, caching, and extra rate limiting.
