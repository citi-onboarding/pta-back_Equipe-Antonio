---
title: ADR-0029
status: accepted
date: 2026-12-09
owners: [Bruno Rodrigues]
tags: [erp, credit, security, rate-limit]
supersedes: null
superseded_by: ADR-0039 (three-page read limit only)
---

# 0029: A manual customer refresh shares the synchronization turn, with a durable per-customer limit

## Context

The synchronization runs every 30 minutes (the `erp-sync` scheduler job, since 2026-12-06), and a seller wants the current credit of one customer before closing an order (US-003). A refresh on demand adds a second writer of ERP data and a way for users to spend the quota of the team key (measured at 20 requests per 60 seconds, shared by everything). Customer writes keep the seller history by comparing with the stored seller, which is only safe with one writer at a time (ADR-0004). The API can run as more than one process.

## Decision

- A refresh writes through the synchronization's own writers, **holding the same lease as a round** (ADR-0003), for at most 60 seconds. It reads the cooldown under that lease. It changes no checkpoint or run record, and of the status only the cooldown (below).
- The limit of **one refresh per customer every 120 seconds is a database row** (`customer_refreshes`), claimed in one statement. `attempted_at` drives the limit and `refreshed_at` dates the data, so a failed attempt never claims fresh data. A refresh that made no ERP read (not configured, cooldown, lease taken) does not spend the window.
- "At most 4 reads" means **4 logical reads** (the customer and up to 3 pages of titles), each repeated at most once as in order submission (ADR-0019): up to 8 requests. _Replaced on 2026-12-11 by ADR-0039: the refresh reads every valid page of titles within the same 15-second deadline._
- A seller who asks to refresh a customer outside the current portfolio gets **`404`**, as for an unknown code. The record read keeps its former-seller view; since ADR-0036 (2026-12-10) it also answers `404` outside the portfolio.
- Errors from the writers are replaced by fixed messages, because database messages can quote record values.
- A `429` with `Retry-After` received by a refresh **records that wait as the synchronization cooldown**, under the same lease: `cooldown_until` is extended, never shortened, capped at 5 minutes (the longest wait the ERP client repeats after). The last attempt, outcome and success of the rounds are not touched. A longer wait is left for the next round, which meets the `429` itself and records it with its own cap.

## Consequences

### Positive

- One writer at a time, so a refresh cannot duplicate or reorder the seller history.
- Repeated clicks cannot spend the quota, whatever the number of processes.
- After the ERP answers a refresh `429`, no other refresh or round calls it until the advertised wait ends (RN-15).

### Negative

- A scheduler trigger during a refresh answers `already_running`, so that round is skipped. The trigger runs every 30 minutes, so other data is about 1 hour old at worst, within the 1 hour of US-002. Accepted by Antonio on 2026-12-09 (review decision D1).
- Two refreshes at the same instant, even of different customers, cannot both run: the second answers `503` and can be repeated.
- A round triggered within a wait recorded by a refresh is skipped (`cooling_down`) instead of waiting for the `Retry-After` and going on; the next trigger runs it. Accepted by Antonio on 2026-12-09 together with recording the wait (review decision D2).
- Refreshes of different customers are not limited together; a burst can exhaust the quota, and users then see `503`. Accepted by Antonio on 2026-12-09 (review decision D6): with seven users such a burst is rare, the limit the task asks for is per customer, and after the first `429` the recorded wait stops further calls. A per-user limit, like the one of order submission, can be added later without changing the API.
  - **Amended on 2026-12-11 (S3-42-A2, decision D2 of Antonio):** each user now starts at most **five refreshes per rolling minute**, across customers, sessions and instances. Five refreshes of about 2 ERP calls each stay under the quota of about 20 calls per minute; paged titles or retries can still cost more, and the recorded wait of the first `429` (RN-15) stops the rest. The limit is a **database row** (`customer_refresh_user_limits`, the newest starts of each user), claimed in one statement under the turn, like the per-customer limit and on the same injected clock, so it holds across instances and restarts; an `express-rate-limit` counter in memory would not (see "An in-memory rate limiter"). A user over the limit is refused (`429`, type `customer-refresh-user-rate-limited`, with `Retry-After`) **before** taking the customer's window or the turn, so repeated clicks never make a round skip. The API gained that new problem type in the `429`; the route did not change.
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
