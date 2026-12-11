## Context

S3-39 serializes proposal requests of one document inside one process. The order
draft already reserves a document in the database with a token (S3-03,
ADR-0026).

## Goals / Non-Goals

**Goals:** one paid read per document, a per-user limit, traceable failures, the
instruction flag and an explicit notice.

**Non-Goals:** verifying excerpts, changing retention, new dependencies.

## Decisions

- **Queue and reservation.** The in-memory queue stays, so requests in one
  process still receive the same proposal. A row in `contract_proposal_claims`
  covers other instances. It is created before the budget check and deleted with
  the proposal insert, or on failure. A claim older than 8 × the model timeout
  plus 5 minutes is taken over; the old token can no longer create.
- **Limit.** The same `express-rate-limit` instance as the upload and the order
  draft, so one counter per user. Like the order draft, it is checked only
  right before the paid analysis (`beforePaidAnalysis`, after the reservation):
  a stored proposal and a 409 do not count, and a 429 frees the reservation.
- **Failure category.** `invalid_output`, the model failure kind, `run_budget`,
  `governance`, `storage` or `unknown`.
- **Instruction flag.** Required in the model answer, stored on the proposal,
  recorded as the fixed governance step. It changes no rule.
- **Notice.** A non-null extracted notice makes `noticeDays` required; 30 days
  stays the default only when none was extracted.

## Risks / Trade-offs

- A process that dies holding a claim blocks that document until the takeover
  time. Same trade-off as the order draft.
- A stored model answer without the new field is refused as invalid output.

## Migration Plan

Additive migration; roll back by reverting the code. Publish with the web.
