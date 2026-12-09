---
title: ADR-0029
status: proposed
date: 2026-12-07
owners: [Bruno Rodrigues]
tags: [erp, credit, security, rate-limit]
supersedes: null
superseded_by: null
---

# 0029: A manual customer refresh shares the synchronization turn, with a durable per-customer limit

## Context

The synchronization runs hourly, and a seller wants the current credit of one customer before closing an order (US-003). A refresh on demand adds a second writer of ERP data and a way for users to spend the quota of the team key (measured at 20 requests per 60 seconds, shared by everything). Customer writes keep the seller history by comparing with the stored seller, which is only safe with one writer at a time (ADR-0004). The API can run as more than one process.

## Decision

- A refresh writes through the synchronization's own writers, **holding the same lease as a round** (ADR-0003), for at most 60 seconds. It reads the cooldown under that lease. It changes no checkpoint or run record, and of the status only the cooldown (below).
- The limit of **one refresh per customer every 120 seconds is a database row** (`customer_refreshes`), claimed in one statement. `attempted_at` drives the limit and `refreshed_at` dates the data, so a failed attempt never claims fresh data. A refresh that made no ERP read (not configured, cooldown, lease taken) does not spend the window.
- "At most 4 reads" means **4 logical reads** (the customer and up to 3 pages of titles), each repeated at most once as in order submission (ADR-0019): up to 8 requests.
- A seller who asks to refresh a customer outside the current portfolio gets **`404`**, as for an unknown code. The record read keeps its `403` and former-seller view.
- Errors from the writers are replaced by fixed messages, because database messages can quote record values.
- A `429` with `Retry-After` received by a refresh **records that wait as the synchronization cooldown**, under the same lease: `cooldown_until` is extended, never shortened, capped at 5 minutes (the longest wait the ERP client repeats after). The last attempt, outcome and success of the rounds are not touched. A longer wait is left for the next round, which meets the `429` itself and records it with its own cap.

## Consequences

### Positive

- One writer at a time, so a refresh cannot duplicate or reorder the seller history.
- Repeated clicks cannot spend the quota, whatever the number of processes.
- After the ERP answers a refresh `429`, no other refresh or round calls it until the advertised wait ends (RN-15).

### Negative

- A scheduler trigger during a refresh answers `already_running`, so that hour's round is skipped and other data can be about 2 hours old, above the 1 hour of RN-15. Proposed mitigation, an operations setting: trigger every 30 minutes.
- Two refreshes at the same instant, even of different customers, cannot both run: the second answers `503` and can be repeated.
- A round triggered within a wait recorded by a refresh is skipped (`cooling_down`) instead of waiting for the `Retry-After` and going on; the next trigger runs it.
- Refreshes of different customers are not limited together; a burst can exhaust the quota, and users then see `503`.
- A database failure between writes leaves part of the new ERP data stored; the data time does not advance.

## Alternatives considered

### A separate lock for refreshes

Rounds would never be skipped, but both writers could touch the same customer and corrupt the seller history.

### An in-memory rate limiter

Simpler, but each process would allow its own refresh and a restart would forget the limit.

### A refresh that records no cooldown after a `429`

The refresh would not write the state of the synchronization, but refreshes of other customers and the next round would keep calling the ERP during the advertised wait, which RN-15 asks to respect.

## References

- Change summary: [`add-customer-refresh`](../changes/add-customer-refresh.md)
- ADR-0003, ADR-0004, ADR-0019
- [ERP API contract](../erp-api-contract.md), [synchronization operations](../erp-sync-operations.md)
