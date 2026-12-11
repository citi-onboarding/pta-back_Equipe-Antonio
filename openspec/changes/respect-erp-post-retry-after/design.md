## Context

See `proposal.md`. The ERP client already parses `Retry-After` for reads, including delta seconds and HTTP dates, but order creation drops it. SEND_ERROR uses `orders.updated_at` for a fixed 30-second wait. A return to DRAFT also uses that wait and can lead to another submit.

## Goals / Non-Goals

**Goals:** Persist the valid 429 POST wait per order, at most 24 hours, enforce it before any retry or return, and keep the existing 30-second minimum and idempotent reconciliation.

**Non-Goals:** Automatically repeat a POST, add a global ERP quota limiter, change read retries, or alter other POST response classes.

## Decisions

- Add nullable `orders.erp_retry_not_before` as an absolute UTC timestamp. It is written atomically with SENDING to SEND_ERROR and history for a valid 429 `Retry-After`, and cleared when a later attempt is claimed or the order is returned to DRAFT. A separate column keeps the status timestamp and audit history truthful; encoding the wait in `updated_at` or a history note was rejected.
- Reuse the ERP client's full `Retry-After` parser for the POST error, without the five-minute automatic read retry cap. Invalid or absent values retain the existing 30-second minimum. Reject dates outside the timestamp range before persistence, so an untrusted header cannot make storage fail. Then cap the stored deadline at 24 hours after the failure (D1 of Antonio, 2026-12-11), so a Retry-After of years cannot hold the order with no way out.
- The service checks the later of `updated_at + 30 seconds` and `erp_retry_not_before` before any ERP search. The repository repeats the condition in the conditional claim to close the cross-instance race. The return-to-draft service checks it before search and its repository repeats it at the row lock; thus returning to DRAFT cannot bypass the wait. The existing 409 type and rounded-up `Retry-After` header represent the remaining time.
- A successful ERP reconciliation can mark SENT even after a previous wait; the wait gates a new user operation, not proof that the ERP already holds the order. Superseded attempts cannot overwrite a newer claim's wait.

## Risks / Trade-offs

- A long valid ERP wait blocks a manual retry and the return to draft for that duration → Honor the advertised deadline up to 24 hours; expose the remaining seconds in the existing header and, past one minute, the minutes in the detail.
- Clock differences across instances could change eligibility → Store an absolute deadline and compare using the service clock; the database conditional claim is the final guard.
- Three active changes modify "Retry of a failed or stuck delivery" → `return-orders-to-draft` and this change carry a byte-identical requirement block that already contains the `hide-foreign-portfolio-existence` rule (ADR-0036), so the consolidated text does not depend on the archive order between them. Archive in the order `hide-foreign-portfolio-existence`, `return-orders-to-draft`, `respect-erp-post-retry-after`.

## Boundary and invalid values

- The deadline is inclusive, like the existing 30-second wait: one millisecond before it the API answers 409 with `Retry-After` 1; exactly at it the retry or return proceeds.
- A `Retry-After` that parses to a date outside the database timestamp range is treated as invalid and keeps the 30-second minimum. This check comes before the cap.
- A valid `Retry-After` longer than 24 hours is stored as 24 hours after the failure.
- A 503 with `Retry-After` on the POST keeps the 30-second wait; only 429 extends it.

## Migration Plan

Apply the additive nullable column before deploying the code. Existing rows have null and keep the old 30-second rule. Rollback can restore the previous code while retaining the unused column; remove it only in a later migration if required. The change is tested with migrated PostgreSQL and the fake ERP.
