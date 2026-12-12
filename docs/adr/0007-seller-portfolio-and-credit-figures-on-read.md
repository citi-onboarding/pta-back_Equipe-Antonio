---
title: ADR-0007
status: accepted
date: 2026-11-29
owners: [Bruno Rodrigues]
tags: [customers, security, credit, rn-08, rn-01]
supersedes: null
superseded_by: ADR-0036 (out-of-scope answers)
---

# 0007: Seller portfolio and credit figures decided on every read from stored data

## Context

S1-18 (US-004) is the first feature that shows customers and credit to people. It has to answer two questions that later features will ask again, so the answers become durable rules:

- **Who may see a customer?** RN-08 says a seller sees only the own portfolio. ADR-0004 stores the history of seller changes, records the kickoff decision that a former seller keeps seeing the period they served, and says that "who sees what is not decided here". Order creation (F05), "my orders" (F09) and the dashboard will all need the same answer, and the first implementation sets the pattern the others copy.
- **How much credit is left, and may the customer order?** RN-01 defines available credit as the limit minus the unpaid receivables (open and overdue). The ERP stores a status on each receivable, but `docs/erp-api-contract.md` and `analysis/reports/receivables-profile.md` show that the status can contradict the paid date. The kickoff of 2026-11-25 added that an overdue receivable blocks a new order even when credit is left. RN-03 (an order total above the available credit) belongs to F06 and is not decided here.

The customer data includes company names and CNPJs, and a CNPJ can belong to a person (a sole trader). A database error message can carry those values, and the shared error handler logs the message of an unexpected error.

## Decision

- **The portfolio is the current `customers.seller_code`, compared exactly.** A seller's code is `users.seller_code`, read from the database on every request, never carried in the session, so a reassignment by the synchronization or a change of the user applies to the next request. The comparison keeps case and spaces. Managers and finance have no portfolio filter; administrators have no access to customers.
- **The portfolio condition is part of the database query,** on the search and on the record, and a receivable is read only after the customer is known to be in scope. It is never a filter applied afterwards.
- **Out of scope answers.** _Superseded on 2026-12-10 by ADR-0036: an existing customer outside the seller's portfolio is now answered 404, exactly like a code that does not exist; a seller without a seller code still gets 403._ A seller without a seller code finds nothing and gets 403 on every record, even for a code that does not exist. A seller asking for an existing customer of another seller gets 403 with no customer data; a code that does not exist gets 404. A seller can therefore tell an existing code from a missing one; this is accepted because the task requires 403 for a foreign customer and the code is a short ERP key, and Antonio (`AntonioNetoG`), the project manager, confirmed it on 2026-11-29.
- **Credit figures come from dates, not from the ERP status.** Only receivables with no paid date count. One due before today in Recife is overdue; one due today or later is open. The stored receivable status is never read. Available credit is the limit minus open minus overdue and can be negative.
- **New-order eligibility lists every reason.** The record lists `OVERDUE_RECEIVABLES`, `CUSTOMER_BLOCKED` and `CUSTOMER_INACTIVE`, in that order, and `allowed` is true exactly when the list is empty. Available credit does not change `allowed`; comparing an order total with it is F06's rule. The calculation is a pair of pure functions that F05 and F06 reuse instead of deriving the rules again.
- **Customer reads never write personal data to a log.** The customers module logs nothing, and its repository rethrows every database failure as one generic error without the original message and without a `cause`, because the logger serializes the cause chain. An answer or a session that breaks its schema is a server fault: the router throws a plain error with a fixed message and no cause (through `sendValidated` in `src/shared/http/send-validated.ts` for answers), so it is logged and answered with 500 instead of surfacing as a 400 that names internal fields. Later features that read customers must keep this.

Until Finance answers, two defaults apply and are written in the specification: the figures use only the receivables the ERP lists (issued since 2026-10-01), and an overdue receivable does not change the customer's stored status.

## Consequences

### Positive

- One rule decides visibility for every later feature, enforced in the query, so a missed filter cannot leak another seller's customer.
- A reassignment and a stale ERP status cannot give a seller access or hide a debt: both are decided on each read from the stored data.
- F05 and F06 start from tested credit functions and from a documented reason list.
- A database failure cannot put a company name or a CNPJ in the portal's log.

### Negative

- Each request reads the user's seller code, one extra query.
- The portfolio is the current seller only. At the kickoff of 2026-11-25 the client decided that a former seller keeps seeing the period in which they served a customer (ADR-0004), and this change does not enforce it: a seller who loses a customer loses sight of it entirely. The task states the portfolio as the seller's own customers and does not mention the former-seller period. On 2026-11-29 Antonio (`AntonioNetoG`), the project manager, accepted deferring it: it becomes a Sprint 2 task, built on the seller change log.
- Telling 403 from 404 lets a seller learn that a customer code exists. (Removed by ADR-0036.)
- Operators lose the database message of a failed customer read in the portal's log and must use the database's own logs.
- The defaults on pre-October receivables may change when Finance answers, which would change these figures.

## Alternatives considered

### Carry the seller code in the session

Rejected: it would change the authentication module, and a reassignment would reach the seller only after a new sign-in.

### Filter by portfolio in the service after reading

Rejected: one forgotten call would expose every customer, and it reads data the caller may not see.

### Answer 404 for a customer of another seller

Rejected for now: it hides the existence of a code, but the task requires 403 for a foreign customer. Revisit if the code is judged sensitive. Adopted on 2026-12-10 by ADR-0036.

### Trust the ERP receivable status

Rejected: the status contradicts the paid date in many rows, so it would count paid debt or hide an overdue one.

### Store the computed credit figures in the database

Rejected: it adds a table to keep in step with the synchronization, and the data is small enough to compute on read.

### Redact personal data in the shared error handler

Rejected for this change: it is a cross-cutting change outside the task. Wrapping the failure at the repository keeps the fix local, and the shared handler can still be improved on its own.

## References

- Accepted on 2026-11-29 by Antonio (`AntonioNetoG`) in the review of PR #11.
- Change summary: `docs/changes/add-customer-lookup.md`
- OpenSpec change: `openspec/changes/archive/2026-11-29-add-customer-lookup/` (capability `customer-lookup`)
- ADR-0004: Seller assignment history
- ADR-0003: ERP integration boundaries
- PRD US-004 and RN-01, RN-02, RN-08, RN-13, RN-14, RN-15
- `docs/erp-api-contract.md` and `analysis/reports/receivables-profile.md` (stale receivable status)
