---
title: ADR-0028
status: proposed
date: 2026-12-08
owners: [Bruno Rodrigues]
tags: [customer-lookup, authorization, credit, billing]
supersedes: null
superseded_by: null
---

# 0028: Scope recent customer activity and overdue disclosure to current portfolios

## Context

Customer lookup exposes two kinds of information with different access rules. S2-21 gives a former seller search visibility and access to ERP titles from the periods they served. ADR-0023 withholds current credit figures after the transfer. S3-14 introduces an activity-ranked list and an overdue boolean, both of which can reveal activity or credit information after a customer changes hands. Portal orders and issued titles also store dates at different levels of precision.

## Decision

- **D1.** A seller's recent list uses the exact current customer seller code and the user's seller code on each request. The query enforces ownership before the five-customer limit. Managers and finance can list customers across portfolios. Text search retains its S2-21 visibility.
- **D2.** The overdue lookup applies the current-ownership condition before reading unpaid due dates for a seller. In a former seller's search result, `hasOverdue: false` means credit information was withheld. The list and record calculations use the same strict comparison of an unpaid ERP receivable's due day against today in Recife. Each list uses a repeatable-read snapshot for authorization and data.
- **D3.** A portal order contributes its creation date in every status except `DRAFT`.
- **D4.** Issued titles follow RN-17 through the shared billed-receivables query. The spreadsheet supplies titles before 2026-10-01 and the ERP supplies titles from that day, with the shared precedence rule for overlaps. Spreadsheet orders do not count as activity. The flag uses only the ERP receivables used by the record.
- **D5.** Rank by the latest Recife civil day across both sources and use ascending ERP customer code for ties. An inner join excludes customers with no qualifying activity. The list can hold fewer than five customers.

## Consequences

### Positive

- A transfer removes the customer from the former portfolio's recent list without removing the historical search access.
- The API withholds the current credit situation from former sellers and uses one overdue definition across both lists and the customer record.
- Ranking has a deterministic order even when different sources report activity on the same day.

### Negative

- Recent customer ranking aggregates stored order and billing activity. Managers and finance exercise the unfiltered query.
- The summary flag uses two meanings for `false` because the client contract exposes only a boolean. Consumers cannot use `false` as proof of the credit situation for a former seller.
- The queries reuse existing data and indexes. There is no migration or operational setup.

## Alternatives considered

### Reuse the historical search scope for the recent list and flag

The search scope keeps customers visible to their former sellers. Reusing it for the recent list would disclose later order activity, and reusing it for the flag would disclose the customer's current credit situation.

### Rank raw timestamps or include the spreadsheet order history

Raw timestamps would rank some portal activity above titles on the same Recife day solely because titles lack a time of day. Including spreadsheet orders would add a third activity source beyond the portal order and issued billing title in S3-14.

## References

- [S3-14 change summary](../changes/add-recent-customer-summaries.md)
- [OpenSpec design](../../openspec/changes/archive/2026-12-08-add-recent-customer-summaries/design.md)
- [ADR-0007: Seller portfolio and credit figures](0007-seller-portfolio-and-credit-figures-on-read.md)
- [ADR-0008: Recife business calendar](0008-recife-business-calendar.md)
- [ADR-0023: Seller at issue](0023-seller-at-issue-for-erp-titles.md)
