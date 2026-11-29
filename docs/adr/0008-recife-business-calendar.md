---
title: ADR-0008
status: accepted
date: 2026-11-29
owners: [Kaio Ruan da Silva Barros]
tags: [time, business-rules, shared]
supersedes: null
superseded_by: null
---

# 0008: Business dates on Recife's civil calendar at a fixed UTC−3

## Context

Several portal rules depend on "today" and on calendar weeks: the closed week of the sales dashboard and overdue days (S1-16), the overdue days on the customer record (S1-18), and later contract deadlines (RN-11) and the 90-day churn horizon (RN-18). The API runs in a container whose time zone is not guaranteed, and an instant such as Sunday 22:00 in Recife is already Monday in UTC. If each feature derived dates on its own, the same request could see different "todays" depending on the code path or the server's time zone. The client decision of 2026-11-26, recorded on the S1-16 card, fixes business dates to Recife at UTC−3.

## Decision

Business dates are civil dates on Recife's calendar, computed by subtracting a fixed three hours from the instant and reading the UTC date. They are represented as `YYYY-MM-DD` strings. A business week runs from Monday to Sunday and is closed only after Sunday ends in Recife. Code reads the instant from an injected clock and derives dates through `src/shared/time/business-date.ts` (`todayInRecife` for today, plus week and day helpers), never from the server's local time zone. Date values passed to SQL are `YYYY-MM-DD` strings cast to `date`.

## Consequences

### Positive

- One "today" for every feature, independent of the server's time zone.
- Boundary cases (Sunday night, midnight, month changes) are testable with a fixed instant.
- Day arithmetic in UTC has no daylight-saving gaps.

### Negative

- If Brazil reintroduces daylight saving time, the fixed offset will be wrong for part of the year, and this ADR must be superseded (for example by `Intl` with `America/Recife`).
- Every feature that needs dates must use the helper and an injected clock, which is a rule reviewers must check.

## Alternatives considered

### `Intl.DateTimeFormat` with `America/Recife`

It would follow any future daylight-saving change, but it depends on the runtime's time-zone data and adds formatting overhead for no gain while Recife keeps UTC−3. It was not selected; it is the natural replacement if the offset changes.

### Server time zone set to `America/Sao_Paulo`

It hides the rule in deployment configuration, breaks when tests or another host run in a different zone, and Sao Paulo does not represent the client's location. It was not selected.

## References

- Accepted on 2026-11-29 by Antonio (`AntonioNetoG`) in the review of PR #12.
- Specification `openspec/specs/sales-dashboard/spec.md`, requirement "Recife business calendar" (change `add-sales-dashboard`, archived).
- `docs/changes/add-sales-dashboard.md`.
- S1-16 task card, client decision of 2026-11-26.
