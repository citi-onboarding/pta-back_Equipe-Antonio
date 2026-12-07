## Context

See proposal.md. The offline model (back #42, ADR-0020, still proposed) writes a
private CSV with `customer_code,band,reason,reason_text,computed_on` and no
seller. Billed titles are the union of ERP titles from 2026-10-01 and spreadsheet
history before it, today inside the sales dashboard query. The portfolio is the
customer's current seller (ADR-0004, ADR-0007); the former-seller access of
ADR-0023 does not apply here.

## Goals / Non-Goals

**Goals:** one response shape for both score sources; portfolio isolation inside
the database statement; an import that is atomic even against another import.

**Non-Goals:** running or scheduling the model, expiring old scores, mixing model
and days rule per customer, and touching other parts of the sales dashboard.

## Decisions

- **New module `churn-risk`**, composed in `src/app`, following `contracts`.
- **Shared SQL, not a module import.** The union of billed titles moves to
  `src/shared/database/billed-receivables.ts` and the exact-integer conversion to
  `src/shared/database/exact-integer.ts`. A pure move: the dashboard tests stay
  untouched. Rejected: duplicating the union (two definitions of revenue).
- **CSV format follows the producer.** The header the model writes, not the
  camelCase one in the task text (agreed with the model owner).
- **Days rule computed on read, never stored.** Rejected: a job writing
  `days_rule` rows, which would go stale daily and need scheduling.
- **Any model row switches the whole list to the model.** Rejected: per-customer
  fallback, which would mix two meanings of "high".
- **The days rule stops at 90 days.** RN-18 calls those customers lost, so they
  leave the list and the counts, as in the model file (Antonio, 2026-12-07).
  Rejected: no upper cut, which filled `high` with customers already lost.
- **One statement for the list read.** The latest model date and the customer
  rows come back together, so a concurrent import cannot mix sources.
- **One statement for the contact.** `INSERT ... SELECT` from `customers` with
  the portfolio condition; no row means `404`, so there is no check-then-write.
- **Import locks the score table** (`EXCLUSIVE`) before deleting and inserting.
  Readers are not blocked; a second import waits. Without the lock two imports of
  different customers can leave both sets.
- **A seller may send the `seller` filter.** It is combined with the portfolio,
  so another name yields an empty list. `GET /api/v1/orders` answers `400`
  instead; the task offers this filter to both roles on this route.
- **No foreign keys and no secondary index.** The migration holds only
  `CREATE TABLE`; the tables are small (about 120 customers), and
  `customer_seller_changes` is the precedent for no foreign key. `CHECK`
  constraints live in SQL; Prisma sees `String`.
- **No CSV dependency.** A small strict reader, modeled on the history preflight.

An ADR records the provisional score and the switch to model scores.

## Risks / Trade-offs

- [Missing history makes a customer look idle, or lost, under the days rule] → recorded in
  the ADR; not fixable here.
- [A reversal title (negative amount) moves `lastPurchaseOn` forward and can hide
  an idle customer] → follows "last title issued"; recorded for review.
- [An old model file keeps being served] → `scoredOn` shows its age; weekly
  refresh is operational (RN-20).
- [Contact marks have no cap of their own] → authenticated, append-only, bounded
  by the global rate limiter.

## Migration Plan

The migration only creates two tables, so the previous version keeps running
against the new schema. Rollback is redeploying the previous version; the tables
can stay. With no import the API serves the days rule. An empty file is refused,
so going back from model to days rule means deleting the score rows by hand.
