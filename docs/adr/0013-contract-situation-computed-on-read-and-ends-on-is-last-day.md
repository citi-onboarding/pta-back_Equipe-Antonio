---
title: ADR-0013
status: accepted
date: 2026-12-01
owners: [Bruno Rodrigues]
tags: [contracts, business-rules, data-contract, time]
supersedes: null
superseded_by: null
---

# 0013: Contract situation is computed on read; `ends_on` is the last day of validity

## Context

DistriLux lost renewal notice deadlines because contract dates were scattered. Task S2-15 stores supply contracts and computes, on the server, the notice deadline (RN-11) and one of four situations (US-021). Two later tasks depend on the table: F20 will write contracts into it (including contracts proposed by the AI agent) and F22 will send notices from it.

RN-11 and US-021 say the situation is "expired" when "the validity has ended", but they do not say whether the end date is still inside the validity. A wrong reading gives a false "expired" or a missed deadline, and it is expensive to change once F20 and F22 write and read the column. The notice deadline and the situation also change every day without any row changing.

## Decision

- `contracts.ends_on` is the **last day of validity**. On that day the contract is still in force. It is `expired` only when today, as the Recife civil date (ADR-0008), is after `ends_on`.
- When a contract has an amendment, `ends_on` holds the end date of the **most recent** amendment and `has_amendment` is true. Whoever writes the row stores the effective end date; the calculation never looks at the amendments.
- The table stores **no calculated value**. The notice deadline (`ends_on` minus `notice_days`) and the situation are computed on every read by server code from the stored dates, an injected clock and the warning window `CONTRACT_NOTICE_WARNING_DAYS` (default 30).
- The order of the rules is fixed: `expired` when today is after `ends_on`; otherwise `notice_overdue` when the deadline is before today; otherwise `notify_by` when the deadline is within the warning window; otherwise `on_track`.
- Auto-renewal does not change the situation. After `ends_on` the contract is `expired`; F20 and F22 store the renewed end date in `ends_on`.

Future changes that write or read contracts must preserve these rules.

## Consequences

### Positive

- The situation is always correct for the day of the request; no job has to refresh it.
- F20 and F22 share one meaning of `ends_on`, and the table can be written without any calculation rule.
- The calculation is a pure function, easy to test at its boundaries (exactly 30 days, deadline today, end today, end yesterday).

### Negative

- Every list request recomputes every contract. This is acceptable for a few dozen rows and must be revisited if the list grows by orders of magnitude.
- The writer (F20, the import script) is responsible for storing the effective end date after an amendment; a wrong stored date gives a wrong situation.
- A client who reads "end of validity" as the first day outside the validity would get a deadline one day late; this is recorded as a decision for the reviewer.

## Alternatives considered

### Store the deadline and the situation in the table

A column or a view would make reads trivial, but the values go stale every day without a row changing, so a daily job would be needed, and F20 would have to write them consistently.

### Treat `ends_on` as the first day outside the validity

This would make "expired" start on `ends_on`. It contradicts the natural reading of "end of validity" in the contracts, and the client describes contracts ending on a given day.

### Let auto-renewal keep the contract in force after `ends_on`

This would hide a contract whose renewal was not recorded. It is out of the scope of this task; F20 and F22 can store the renewed end date.

## References

- OpenSpec change: `openspec/changes/archive/2026-12-01-add-contract-deadlines/`
- Change summary: `docs/changes/add-contract-deadlines.md`
- [ADR-0008](0008-recife-business-calendar.md): Recife calendar
- PRD: RN-11, RN-13, US-021
