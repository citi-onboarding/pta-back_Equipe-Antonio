---
title: ADR-0040
status: proposed
date: 2026-12-11
owners: [Kaio Ruan da Silva Barros]
tags: [orders, erp, idempotency, database]
supersedes: null
superseded_by: null
---

# 0040: Store the ERP's 429 wait on the order and enforce it on retry and return

## Context

ADR-0021 lets a seller retry a `SEND_ERROR` order 30 seconds after the failure (D65), checked in the use case and in the conditional claim. When the ERP answers an order `POST` with `429` and a long `Retry-After`, the portal ignored it: a retry 31 seconds later posted again while the ERP had asked the team to wait (S3-38-A3). Returning the order to draft and submitting again bypassed the wait in the same way. Kaio decided that a manual retry honors the ERP's advertised wait. Antonio capped that wait at 24 hours and kept the return to draft blocked during it (decisions D1 and D2, 2026-12-11).

The wait must hold across API instances and restarts, must not distort `updated_at`, which fences the claims and dates the status, and must not cap a long valid header at the five minutes the read retries use, but must not hold an order for years either: the rest of the back limits ERP waits.

## Decision

- The ERP client returns the full `Retry-After` of a `429` order `POST`, as seconds or an HTTP date, without the five-minute read cap. It still never repeats the `POST`.
- The stored wait is at most **24 hours** after the failure (`maxErpPostWaitMs`, D1 of Antonio). A header that ends past 9999-12-31 is invalid, checked before the cap.
- The sender stores the absolute deadline in the nullable `orders.erp_retry_not_before`, in the same fenced write that takes `SENDING` to `SEND_ERROR`. A superseded attempt writes nothing. Any other closing, a claim, a refusal, `SENT` or a return to draft clears it.
- A retry and a return to draft wait for the later of 30 seconds after the failure and that deadline. Both limits are inclusive. Before them, the answer is `409 order-being-sent` with the remaining whole seconds in `Retry-After`, and the ERP is not called. Past one minute, the detail says about how many minutes are left. The conditional claim repeats the condition in the database; the return repeats it at the row lock.
- An absent, invalid or unstorable header (past 9999-12-31) keeps the 30 seconds. A `503` keeps the 30 seconds.

## Consequences

### Positive

- No new `POST` reaches the ERP while it asked the portal to wait, from any instance or entry point.
- `updated_at` and the history stay truthful; the deadline is a separate fact.

### Negative

- A long valid wait blocks the seller's retry and return to draft for up to 24 hours. The remaining seconds are in the answer. A wait longer than 24 hours is cut, so a retry may post while the ERP still asks to wait; it searches first and repeats the same idempotency key.
- If the `POST` gets a `429` and the write of `SEND_ERROR` then fails, the order stays `SENDING` with no stored wait; after 2 minutes a retry takes it over and posts again without honoring the `Retry-After`. It searches first and reuses the same key, so no order is duplicated.
- One additive nullable column and its migration. A rollback of the code leaves the column unused.

## Alternatives considered

### Encode the wait in `updated_at`

Moving `updated_at` into the future would reuse the existing claim condition, but it would falsify the status time and break the equality fences of the claims.

### Store the wait in a history note

The note is free text for people, and the claim would need to parse it inside the conditional update.

### Cap the wait at five minutes, like the reads

Rejected by Kaio's decision: the portal would still post against the ERP's advertised wait.

### No cap

Rejected by Antonio (D1, 2026-12-11): a `Retry-After` of years would leave the order in `SEND_ERROR` with no retry and no return to draft. Twenty-four hours covers a daily ERP quota without holding an order for more than a day. One hour was the other option considered.

## References

- ADR-0021, D65 and review item 35.3.
- OpenSpec change `respect-erp-post-retry-after`; `return-orders-to-draft` carries the same requirement text.
- S3-38 finding A3, `tasks/S3-38/S3-38-A3-prompt.md`.
