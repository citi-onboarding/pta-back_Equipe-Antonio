---
title: ADR-0026
status: proposed
date: 2026-12-08
owners: [Alam Guilherme Tavares Menezes]
tags: [contracts, finance, authorization]
supersedes: null
superseded_by: null
---

# 0026: Scope operational notices by role and current portfolio

## Context

The portal and mobile app need a shared feed of contract deadlines and orders waiting for finance. The contract list is manager-only. Notices give sellers limited access to contract deadline data, so the feed needs an independent authorization boundary.

## Decision

The backend computes notices on each request. Managers may read both sources, finance users may read waiting orders, and sellers may read contract notices for customers currently assigned to them. The seller query enforces the current assignment and a usable seller code before returning any contract data. Customer reassignment changes visibility on the next request.

The feed publishes the notice kind, localized text, reference date and a relative link. The contracts and orders modules retain their own data access and are composed by the application layer.

## Consequences

### Positive

- Current ownership and order status determine visibility without maintaining a separate store of notifications.
- Both clients share an authorization boundary and OpenAPI response contract.

### Negative

- A failure in either permitted data source fails the whole request for a manager. Callers must handle an unavailable feed.
- Consumer navigation must honor role-specific paths and the seller fallback. No database migration is required.

## Alternatives considered

### Store notices at creation time

This would support durable delivery and read markers. It would also require invalidation or repeat authorization on reassignment and would extend the work beyond a read-only feed.

### Filter contract notices after fetching them

This would make seller requests retrieve rows from outside the current portfolio. Applying authorization in the query keeps those rows out of the seller read.

## References

- [Operational notices proposal](../../openspec/changes/add-contract-and-finance-notices/proposal.md)
- [ADR-0013: Contract situation and validity](0013-contract-situation-computed-on-read-and-ends-on-is-last-day.md)
- [ADR-0022: Finance approval](0022-financial-approval-of-credit-blocked-orders.md)
