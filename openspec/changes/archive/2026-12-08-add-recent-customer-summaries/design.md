## Context

S2-21 allows former sellers to find customers they served and withholds credit information after a transfer (ADR-0023). The customer record already calculates overdue receivables from the ERP copy using the Recife business calendar (ADR-0007 and ADR-0008). S3-13 has a separate delta for customer refresh.

## Goals / Non-Goals

**Goals:** Reuse customer summaries, read-side authorization, and the business calendar while keeping activity ranking and credit disclosure consistent within each request.

**Non-Goals:** Customer record and refresh changes, changes to search matching and sorting, data writes, schema changes, and new ERP calls.

## Decisions

1. **Apply current ownership where the data is read (D1, D2).** Reuse `resolveScope` and `portfolioOf` with `withRecordSnapshot` for both lists. Constrain the recent query and the separate unpaid due-date query by an exact current `customers.seller_code` for sellers. Keep the existing current-or-former portfolio filter for text search. Applying it to recent customers would expose activity after a transfer. Filtering results after the recent query would also make the limit apply to the wrong set of customers. For a former seller, `hasOverdue: false` withholds the credit situation.
2. **Rank by the latest qualifying Recife day (D3–D5).** Aggregate the union of non-draft portal orders and `billedReceivables` by customer, join those results to customers, and sort by latest day descending and ERP code ascending before limiting to five. Use `orders.created_at` converted to the Recife civil day and the billed title's stored issuance date. Use RN-17 billing sources so the cutoff is applied consistently. Spreadsheet orders would expand the agreed activity sources. Comparing raw timestamps would give timed events an artificial priority over titles stored as dates.
3. **Share the overdue predicate.** Read unpaid ERP due dates in one query for only the selected customer codes. Search keeps its matching, order and cap before the batch read. Skip it when there are no selected codes. Use the same exported predicate in the flag and record calculation, comparing against `todayInRecife(now())`. Keep comparisons out of SQL so the rules share one implementation. Reuse snapshot reads to keep the user code, customer ownership and title data consistent across queries.
4. **Validate summaries and regenerate the contract.** Add a list-item type without expanding the base type used by records. Add a dedicated recent response schema and register the literal route before the parameterized record route. Reuse the role guard, validated serialization, and redacted storage error handling. Record the authorization and ranking decisions in an ADR.

## Risks / Trade-offs

- A transfer during a request could otherwise lead to inconsistent visibility → resolve the seller code and both reads in the same repeatable-read snapshot.
- Ranking all eligible customers can scan the billed titles and orders for a manager → verify the two-second budget with the agreed fixture before considering an index.
- A literal route can be captured as a customer code → register recent before the customer record and verify the mounted route through integration tests.
- Overlapping S2-21 and S3-13 deltas can overwrite each other during archive → replace only Customer search and add distinct requirements for the other changes.

## Migration Plan

Deploy the backend before the portal starts calling recent customers. The existing portal decoder accepts the added summary field. The generated API contract documents both changes without a database migration. To roll back after the portal adopts the route, revert the consuming portal change first and then revert the backend.
