---
title: ADR-0023
status: proposed
date: 2026-12-06
owners: [Alam Guilherme Tavares Menezes]
tags: [customers, sales-dashboard, rn-08, rn-17]
supersedes: null
superseded_by: null
---

# 0023: Attribute ERP titles by the seller on their Recife issue date

## Context

ADR-0004 records ERP seller transfers and recommends using detection time while the ERP timestamp is uncertain. ADR-0007 deferred former-seller access and limited customer lookup to the current portfolio. S2-21 applies the kickoff transfer rule to customer lookup and ERP revenue using that recorded history. S2-22 supplies weekly revenue from spreadsheet history before 2026-10-01 and the ERP copy from that day.

## Decision

- For customer lookup and ERP title attribution, replace ADR-0004's interim detection-time cut with the Recife civil day (fixed UTC−03:00 per ADR-0008) of `erp_changed_at`. Order each customer's transfers by `erp_changed_at`, `detected_at`, and `id`. A title's seller is the new seller of the last transfer at or before its issue day, the previous seller of the first transfer for earlier titles, or the current seller when no transfer is recorded. The new seller gets the titles issued on the transfer day.
- Amend ADR-0007's customer lookup scope. A former seller with an exact match in the customer's recorded transfers may find and open the customer. The database filters the returned ERP titles to that seller's served periods. The response has `access: FORMER_SELLER`, with null credit and eligibility fields. It skips the unpaid-receivables read. A repeatable-read snapshot keeps the access decision, titles, and any credit calculation consistent if a transfer commits during the request. The current seller, MANAGER, and FINANCE have `access: FULL`.
- Use the same parameterized SQL expression for historical customer titles and the ERP portion of weekly revenue. Preserve S2-22's current-seller attribution for spreadsheet rows, as well as its coverage and deduplication rules. The dashboard's overdue list remains scoped to the current portfolio. Order reads retain ADR-0017's authorship rule.
- Keep the existing seller history index. The composite index on customer code and ERP change time was tested in a disposable PostgreSQL database. The planner retained the same history scans and shared buffer counts on the S2-21 acceptance fixture.

## Consequences

### Positive

- Sellers retain access to the billing periods they served. Weekly seller revenue follows those same periods.
- The week and previous-week totals and the state breakdown preserve the S2-22 accounting rules.
- The permission predicate runs inside the customer and title queries. Former seller responses disclose no credit position.

### Negative

- If the ERP leaves `atualizadoEm` unchanged on reassignment, the cut predates the real transfer. The former seller sees fewer titles and the new seller can receive credit for titles that the former seller served.
- Transfers before the first synchronized copy remain unrecoverable.
- API consumers must support the access mode, the title list, and the six nullable fields. Application rollback restores the previous customer record contract and attribution query without a data rewrite.

## Alternatives considered

### Detection timestamp as the cut

Detection can follow the real transfer and move new-seller titles to the former seller. S2-21 uses the ERP date with detection time reserved for deterministic ordering.

### Current seller for any title before the first recorded transfer

This gives earlier Surubim titles to the new seller and loses the former seller's first recorded period.

### Join titles to every matching transfer

A title can match more than one transfer. Scalar lookups preserve one row per title so weekly revenue remains additive.

## References

- [ADR-0004](0004-seller-assignment-history.md)
- [ADR-0007](0007-seller-portfolio-and-credit-figures-on-read.md)
- [ADR-0008](0008-recife-business-calendar.md)
- [ADR-0017](0017-order-read-visibility.md)
- [S2-22 weekly revenue history](../changes/include-history-in-weekly-revenue.md)
- [S2-21 OpenSpec change](../../openspec/changes/preserve-former-seller-history/proposal.md)
- [Change summary](../changes/preserve-former-seller-history.md)
