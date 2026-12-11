## Context

Contact marks are append-only rows in `churn_contacts`; the list shows the latest one per customer. The monitoring metrics count the stored marks of each month as contacts. See proposal.md for the motivation.

## Goals / Non-Goals

**Goals:**

- Clear the contact shown in the list for every user, without losing the stored marks.
- Reuse the portfolio rule of the mark in the same single statement, so a transfer between the check and the write cannot slip through.

**Non-Goals:**

- A risk cycle that clears marks automatically.
- Changing what the monitoring metrics count.

## Decisions

- **Soft clear with two nullable columns (`cleared_at`, `cleared_by`).** The unmark sets them on every mark of the customer that is not cleared yet; the list reads only marks with `cleared_at` null. Alternative rejected: deleting the rows, which would erase the audit of who marked and when, and would silently change past months of the monitoring metrics.
- **`200` with `contactedAt: null` instead of `204`.** The response is validated against a schema like every other answer, and the portal gets the new state. An unmark with nothing to clear answers the same, so a retry is safe.
- **Same `404` as the mark.** The customer is looked up in the caller's reach first; an unknown code, another seller's customer, and a seller without a code all get the mark's problem body.

## Risks / Trade-offs

- [A mark made by mistake and cleared still counts in the monitoring metrics as a contact] → The metrics keep their current rule (every stored mark); changing it is a product decision left to the manager.
- [Concurrent mark and unmark] → Each is one statement; whichever commits last wins, and the list shows the result.

## Migration Plan

Deploy the additive migration with the API. Rollback: the old API ignores the two columns, so a cleared mark would show again until the new API returns; no data is lost.
