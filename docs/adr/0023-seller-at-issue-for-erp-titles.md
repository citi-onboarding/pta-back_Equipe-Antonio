---
title: ADR-0023
status: accepted
date: 2026-12-06
owners: [Alam Guilherme Tavares Menezes]
tags: [customers, sales-dashboard, rn-08, rn-17]
supersedes: null
superseded_by: null
---

# 0023: Attribute titles to the seller on their Recife issue date

## Context

ADR-0004 records ERP seller transfers and recommends using detection time while the ERP timestamp is uncertain. ADR-0007 deferred former-seller access and limited customer lookup to the current portfolio. S2-21 applies the kickoff transfer rule to customer lookup and to revenue using that recorded history. S2-22 supplies revenue from spreadsheet history before 2026-10-01 and the ERP copy from that day. S2-28 moved those receivables into one shared revenue section that the weekly revenue and the monthly revenue read.

## Decision

- For customer lookup and title attribution, replace ADR-0004's interim detection-time cut with the Recife civil day (fixed UTC−03:00 per ADR-0008) of `erp_changed_at`. Order each customer's transfers by `erp_changed_at`, `detected_at`, and `id`. A title's seller is the new seller of the last transfer at or before its issue day, the previous seller of the first transfer for earlier titles, or the current seller when no transfer is recorded. The new seller gets the titles issued on the transfer day.
- Amend ADR-0007's customer lookup scope. A former seller with an exact match in the customer's recorded transfers may find and open the customer. The database filters the returned ERP titles to that seller's served periods. The response has `access: FORMER_SELLER`, with null credit and eligibility fields. It skips the unpaid-receivables read. A repeatable-read snapshot keeps the access decision, titles, and any credit calculation consistent if a transfer commits during the request. The current seller, MANAGER, and FINANCE have `access: FULL`. The record is published as one schema per access mode, discriminated by `access`.
- A former seller's record also carries data from after the transfer, accepted by the project manager on 2026-12-06: the payment date of a title they served that was paid after the transfer, the customer's current status, and the current seller code. No title issued after the transfer and no credit figure reaches them.
- Use the same parameterized SQL expression for historical customer titles and for every title of the shared revenue section, spreadsheet or ERP. The weekly revenue and the month detail by seller (S2-28) therefore split revenue in the same way. A customer without a recorded transfer keeps its current seller, so S2-22's attribution holds for it. Totals, the state breakdown, the monthly series, and the categories do not change; only the split by seller does. The dashboard's overdue list remains scoped to the current portfolio. Order reads retain ADR-0017's authorship rule.
- The series and the categories do not read the seller. On the S2-21 acceptance fixture (150 customers, 600 ERP titles, 50 transfers), `EXPLAIN (ANALYZE, VERBOSE)` shows the seller lookups only in the week and in the month sellers, so the shared section is not split.
- Keep the existing seller history index. The composite index on customer code and ERP change time was tested in a disposable PostgreSQL database. The planner retained the same history scans and shared buffer counts on the S2-21 acceptance fixture.
- Archive the S2-22 change (`include-history-in-weekly-revenue`) before the S2-21 change. Both modify the weekly revenue requirement; archiving S2-22 afterwards would restore the current-seller rule for spreadsheet titles. Back #48 archived S2-22 first on 2026-12-06.

## Consequences

### Positive

- Sellers retain access to the billing periods they served. Weekly and monthly seller revenue follow those same periods.
- A transfer no longer hands the previous seller's spreadsheet months (January 2025 to September 2026) to the new seller.
- The week and previous-week totals, the state breakdown, the monthly series, and the categories preserve the S2-22 and S2-28 accounting rules.
- The permission predicate runs inside the customer and title queries. Former seller responses disclose no credit position.

### Negative

- If the ERP leaves `atualizadoEm` unchanged on reassignment, the cut predates the real transfer. The former seller sees fewer titles and the new seller can receive credit for titles that the former seller served.
- The opposite also happens. The synchronization records the `atualizadoEm` of the customer when it detects the transfer. If the synchronization is stopped and the customer gets another ERP edit after the transfer, `erp_changed_at` falls after the real transfer. The former seller then sees, and is credited with, titles issued between the real transfer and that edit.
- Transfers recorded with ERP timestamps out of order are still ordered by `erp_changed_at`. The chain then no longer ends at the current seller, and titles after the latest ERP timestamp go to that transfer's new seller instead of the current one.
- Transfers before the first synchronized copy (2026-12-06) are not recorded. Before the first recorded transfer, every title belongs to that transfer's previous seller, who sees all earlier ERP titles of the customer, including periods another seller served before that copy.
- API consumers must support the access mode, the title list, and the six null fields. The web portal rejects them today, so this change reaches `main` together with the web task. Application rollback restores the previous customer record contract and attribution query without a data rewrite.

## Alternatives considered

### Detection timestamp as the cut

Detection can follow the real transfer and move new-seller titles to the former seller. S2-21 uses the ERP date with detection time reserved for deterministic ordering.

### Current seller for any title before the first recorded transfer

This gives earlier Surubim titles to the new seller and loses the former seller's first recorded period.

### Current seller for spreadsheet titles

S2-22 credited spreadsheet titles to the current seller. Keeping that rule beside the seller at issue for ERP titles would make one transfer move the previous seller's whole spreadsheet history to the new seller in the month by month, the loss this task removes. The project manager chose one rule for every title on 2026-12-06.

### Join titles to every matching transfer

A title can match more than one transfer. Scalar lookups preserve one row per title so weekly revenue remains additive.

### Two shared revenue sections, with and without the seller

Not needed: PostgreSQL drops the unused seller column in the series and the categories, as the measurement shows.

## References

- [ADR-0004](0004-seller-assignment-history.md)
- [ADR-0007](0007-seller-portfolio-and-credit-figures-on-read.md)
- [ADR-0008](0008-recife-business-calendar.md)
- [ADR-0017](0017-order-read-visibility.md)
- [S2-22 weekly revenue history](../changes/include-history-in-weekly-revenue.md)
- [S2-28 monthly revenue](../changes/add-monthly-revenue.md)
- [S2-21 OpenSpec change](../../openspec/changes/preserve-former-seller-history/proposal.md)
- [Change summary](../changes/preserve-former-seller-history.md)
