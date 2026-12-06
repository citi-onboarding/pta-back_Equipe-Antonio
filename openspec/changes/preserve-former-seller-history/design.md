## Context

Customer lookup currently resolves seller scope on each request and derives credit from stored receivables. Weekly revenue joins ERP and spreadsheet receivables to the customer copy after the S2-22 source filters. The append-only seller history already carries the fields needed for ERP title attribution.

## Goals / Non-Goals

- Share one attribution rule across customer lookup and dashboard aggregation while preserving module isolation.
- Enforce title and portfolio scoping in SQL. Keep order authorization, overdue-customer scoping, and spreadsheet attribution governed by their existing rules.

## Decisions

1. Apply the kickoff rule directly (D-A). Use the ERP change timestamp and the Recife civil day (D-B), with detection timestamp and row ID as tie breakers. This supersedes ADR-0004's interim detection-time rule for these reads. Falling back to the current seller before the first recorded transfer would credit the wrong seller in the Surubim example. Use the first transfer's previous seller for that period (P-1).
2. Use a shared parameterized Prisma SQL expression with scalar lookups and reuse it in the two repositories. Joining titles directly to the change log could multiply revenue rows. Preserve the S2-22 union, source filters, title deduplication and customer join. Apply historical attribution only to the ERP branch and carry the customer's current seller for spreadsheet rows.
3. Keep exact seller-code matching. Search and record selection include the current portfolio and transfers from the caller's code. Determine full or former-seller access on the record read (P-2 and P-3). The SQL that reads ERP titles applies the seller predicate even after the record is authorized. A former record skips the unpaid receivables read and returns null credit fields (D-C). Reading all titles and filtering in memory would expose data to the wrong layer.
4. Resolve scope from stored session-user data on each request. Reuse the generic customer read error path. The overdue-customer list keeps the current-portfolio predicate (D-D), and order reads retain the authorship rule from ADR-0017.
5. Measure search, title reads and weekly revenue with `EXPLAIN (ANALYZE)` on the acceptance fixture. Keep the existing index unless the plan justifies a composite index on customer and ERP change time. Record that decision and update ADR-0004 and ADR-0007 through a new ADR.

## Risks / Trade-offs

- A stale ERP change timestamp moves the cut earlier than the real transfer. The former seller can see fewer titles and the new seller can receive revenue that the former seller served.
- A transfer can change the seller breakdown between requests. The weekly totals and state breakdown must still reconcile.
- The new access mode can deliver null credit fields to existing API consumers. Regenerate the OpenAPI document and call out this contract change for web and mobile.

## Migration Plan

Deploy the API and regenerated contract together. If measurements justify the index, add it through a new additive migration before deploying the query. Application rollback restores the previous read behavior with no rewrite of stored titles or seller history.
