## Context

See `proposal.md` for the motivation. S1-05 copies ERP customers, products and receivables into `customers` and `receivables` (`prisma/schema.prisma`). `customers.seller_code` holds the ERP `vendedor` string, which is the seller's name, and `users.seller_code` (S1-06) holds the same value for seller accounts. `receivables.customer_code` has no foreign key to `customers`, but each synchronization round reads all customers before receivables, so a receivable without a local customer only appears when the ERP creates the customer during a round. The ERP status of a receivable can lag behind its due date (`docs/erp-api-contract.md`), so overdue state comes from `due_on` and `paid_on`.

The session middleware puts `{ id, email, role }` in `response.locals.authenticatedUser`; `requireRole` in `src/shared/http/require-role.ts` returns 401 or 403 Problem Details. `problemHandler` maps a `ZodError` to 400 and any unexpected error to a generic 500. Express 5 exposes `request.query` as a getter, so `src/modules/erp-sync/erp-sync.router.ts` parses `request.query` with a schema instead of replacing it.

## Goals / Non-Goals

**Goals:**

- Two read routes in a new `sales-dashboard` module, isolated from other modules, with injected database access and an injected clock.
- A Recife business-calendar helper in `src/shared/time/`, shared with S1-18.
- Portfolio filtering inside the database query.

**Non-Goals:**

- No migration, index or schema change. No change to `auth` or to the session shape.
- No caching or snapshot across requests: each request reads the current copy.

## Decisions

1. **Module layout.** `src/modules/sales-dashboard/` holds `sales-dashboard.router.ts`, `.service.ts`, `.repository.ts`, `.schemas.ts` and `.openapi.ts`, following `erp-sync`. `pnpm gen:module` may create the skeleton after its output is checked. `src/app/create-app.ts` mounts the router at `/api/v1/sales-dashboard` after `app.use("/api/v1", authenticate)`, with `requireRole(MANAGER, FINANCE)` on the revenue route and `requireRole(SELLER, MANAGER, FINANCE)` on the overdue route. `src/app/create-api-contract.ts` registers the operations. _Alternative rejected:_ adding the routes to `erp-sync`, which would mix synchronization with reporting.

2. **Clock injection.** The service receives `now: () => number`. `createApp` accepts an optional `salesDashboard` override (like the existing `erpSync` override) so HTTP and integration tests fix the instant. _Alternative rejected:_ fake timers in HTTP tests, which also freeze timers used by Supertest and the database driver.

3. **Recife calendar.** `src/shared/time/business-date.ts` converts an instant to a civil date by subtracting three hours and reading the UTC date, and derives Monday-to-Sunday weeks from civil dates represented as `YYYY-MM-DD` strings. The fixed offset follows the client decision of 26/11/2026 recorded on the card; Brazil has no daylight saving time since 2019, so it matches `America/Recife` today. _Alternative rejected:_ `Intl` with `America/Recife`, which depends on the runtime's time-zone data for no current gain. S1-18 (pull request #11) added the same helper first, so this change extends it: `todayInRecife` is its single "today", implemented with the fixed offset. Recorded as ADR-0008, because the rule is shared by more than one feature.

4. **`weekStart` validation in two layers.** The Zod query schema rejects a value that is not a single string, does not match `YYYY-MM-DD`, is not a real date or is not a Monday; `problemHandler` turns that into 400. The service, which owns the clock, rejects a week that is not closed or that starts before `2026-10-12` (week or previous week before `2026-10-01`), and the router maps that domain result to a 400 `HttpProblem` whose detail names the earliest covered week and whose `reason` member is `open` or `not_covered`, so a client never reads the detail text. Refusing the weeks before `2026-10-12` stays for now by Antonio's decision of 2026-11-29; it is a flag to revisit when the historical load (F11) arrives. The coverage start is one named constant, so the historical load (F11) can move it later.

5. **Queries.** The repository uses parameterized `$queryRaw` with an inner join from `receivables` to `customers`, which drops receivables without a local customer. Revenue is aggregated in SQL for both weeks at once (`SUM(...) FILTER (WHERE issued_on BETWEEN ...)` per week, grouped by seller code and by state); the service derives totals from the breakdown so totals always equal the sum of entries. Overdue rows are selected with `due_on < $asOf AND paid_on IS NULL`; for a seller, the same statement adds `customers.seller_code = (SELECT seller_code FROM users WHERE id = $userId)`, which matches nothing when the user has no seller code. Dates are passed as `YYYY-MM-DD` cast to `date`, so the server time zone never shifts them. `SUM` results arrive as `bigint` and are converted to numbers after a safe-integer check. _Alternatives rejected:_ loading all customers and filtering in memory (forbidden by the card and RN-08); reading the seller code in a separate query (an extra round trip and a window where the code changes between reads).

6. **Grouping and ordering in the service.** The service groups overdue rows by customer, computes `daysOverdue` as calendar days between `dueOn` and `asOf`, sums `overdueCents`, and sorts customers by `maxDaysOverdue` desc, `overdueCents` desc, `customerCode` asc; receivables inside a customer by `daysOverdue` desc, then `number` asc; breakdown entries by `totalCents` desc, then name asc. The trailing keys only make the output stable; the card fixes the leading keys.

7. **Seller matching.** Seller codes are compared exactly as stored, without case or accent normalization, consistent with S1-05 and the S1-06 seed. `seller` in both responses is that stored value.

8. **Contract.** Response schemas are Zod objects registered for OpenAPI, and every response goes through the shared `sendValidated` of `src/shared/http/send-validated.ts` (added by S1-18), so a body outside its schema is a logged 500, never a 400. `openapi.json` is regenerated with `pnpm openapi:generate`.

## Risks / Trade-offs

- [A receivable whose customer is created in the ERP during a round is hidden until the next round] → accepted by decision B2; documented in the change summary.
- [Revenue follows the current seller, so a portfolio transfer moves past revenue] → accepted by Antonio on 2026-11-29. Attributing revenue through the seller history of ADR-0004 is a Sprint 2 task.
- [No index on `receivables.issued_on` or `due_on`] → about 300 receivables per month today; measure before adding a migration in another change.
- [A seller code typed with different case on the user record matches no customer] → exact matching is the current rule; the seller sees an empty list rather than another portfolio.
- [S1-18 created the same helper in parallel] → S1-18 (#11) merged first; this branch was rebuilt on `develop` with only the S1-16 diff and extends its helper.

## Migration Plan

No migration. Deploy the API; rollback is removing the routes. Clients that do not call the new routes are unaffected.

## Open Questions

None that change the specs. The reviewer and approver of this change is Antonio (`AntonioNetoG`), as the task card says.
