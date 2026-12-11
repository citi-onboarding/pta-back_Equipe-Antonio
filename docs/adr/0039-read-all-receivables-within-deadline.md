---
title: ADR-0039
status: proposed
date: 2026-12-10
owners: [Kaio Ruan da Silva Barros]
tags: [orders, customers, erp, credit]
supersedes: ADR-0019 and ADR-0029 (three-page read limit only)
superseded_by: null
---

# 0039: Read every valid receivables page within the ERP deadline

## Context

Order submission and manual customer refresh share a receivables reader. The order detail also uses it to show live credit (`readLiveCredit`, its own 5-second deadline, remembered for 60 seconds). ADR-0019 limited it to three pages of 50 titles, and ADR-0029 reused that limit for refresh. A valid customer with 160 covered titles therefore received 503 before the fourth page was read. A cut list cannot support a reliable credit decision or refresh.

## Decision

Read every page reported by the ERP at `tamanho=50`, under the existing shared 15-second deadline. Keep the page completeness, customer identity and duplicate title checks. If any read or check fails, submission returns a safe 503 without a credit decision and refresh writes no partial result. The order submission's deadline failure detail is clear Portuguese. The existing at-most-one retry per logical read remains. This supersedes only the three-page limit in ADR-0019 and ADR-0029; their other rules remain in force.

## Consequences

### Positive

- A customer with 160 valid covered titles can submit and refresh when the reads fit within the deadline.
- Credit is still calculated only from a complete, validated title set.

### Negative

- More ERP reads can spend more of the team quota, and a large title set uses more memory. The order detail also reads every page: a customer with many titles costs one call per page of 50 on each detail view not remembered within 60 seconds, and a listing that does not finish within 5 seconds shows the detail without live credit.
- A listing that cannot finish within 15 seconds still fails closed. The ERP quota policy is tracked in S3-42.

## Alternatives considered

### Raise the fixed page cap

A larger fixed cap would fail another valid customer. The existing deadline and integrity checks supply the operational boundary.

## References

- [OpenSpec change](../../openspec/changes/read-all-customer-receivables/proposal.md)
- [S3-13 active delta](../../openspec/changes/add-customer-refresh/specs/customer-lookup/spec.md)
- [Change summary](../changes/read-all-customer-receivables.md)
- [ERP API contract](../erp-api-contract.md)
