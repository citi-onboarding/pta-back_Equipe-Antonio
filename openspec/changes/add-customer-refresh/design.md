## Context

See proposal.md. The record read and the credit calculation already exist; the synchronization owns the ERP-to-database writers, which require its lease and keep the seller history. The team key's measured quota is 20 requests per 60 seconds. Modules do not import each other, so the composition lives in `src/app`.

## Goals / Non-Goals

**Goals:** reuse `getRecord`, `createErpClient` and the synchronization's customer and title writers (with the seller history); a limit that holds across processes.

**Non-Goals:** a global ERP rate limiter.

## Decisions

- **Composition in `src/app/create-customer-refresh.ts`**, with injected database, environment, logger, records reader, `fetch` and clock. The customers module only owns the slot table and the contract.
- **Share the synchronization lease** (60 s expiry). Rejected: a separate lock, which would let a concurrent round duplicate seller history.
- **Durable slot claimed in one statement** (`INSERT … ON CONFLICT DO UPDATE … WHERE attempted_at <= now − 120 s`). Rejected: in-memory limiter and read-then-write, which fail with two processes.
- **Two columns:** `attempted_at` drives the limit, `refreshed_at` the data time; one column would let a failed attempt claim fresh data.
- **Order:** authorize on stored data → configuration → claim → lease → cooldown → all ERP reads (15 s) → writes in one transaction under the lease (customer, seller history, titles, removal of the customer's titles since `ERP_RECEIVABLES_START` missing from the complete snapshot, `refreshed_at`), within the remaining 10 s write budget, with the 5 s cap on individual statements → read record → release. Cooldown or a busy lease gives the claim back.
- **404 instead of 403 for sellers** on the refresh, on purpose (task security test); the record read is unchanged.
- **Read all complete receivables pages within 15 seconds**, each logical read retried at most once, as in order submission (ADR-0039). The former fixed four-read limit was removed by S3-38-A1.
- **Errors from the writers are rethrown with a fixed message and no cause**, because database messages can quote record values.
- **An ERP `429` with `Retry-After` on a refresh records the sync cooldown** (`extendCooldown`: extends `cooldown_until`, never shortens it, capped at 5 minutes, under the lease; no other status field changes). If the cooldown cannot be recorded, the answer stays 503 and `CUSTOMER_REFRESH_COOLDOWN_NOT_RECORDED` is logged. Rejected: leaving the wait unrecorded, which let other refreshes and the next round call the ERP within it.
- An ADR records the shared lease, the slot table, 404 vs 403 and the two RN-15 limits below.

## Risks / Trade-offs

- [Bursts over different customers are not limited] → the ERP answers 429, the user sees 503 and the recorded wait stops further calls; accepted with the review (D6) and recorded in the ADR.
- [A round triggered within a wait recorded by a refresh is skipped instead of waiting and going on] → accepted with the review (D2); the wait is capped at 5 minutes and a completed round clears it.
- [A scheduler trigger during a refresh skips that round] → the lease is held only for the refresh, and the trigger runs every 30 minutes, so data is about 1 h old at worst (US-002); accepted with the review (D1).
- [A database failure during the writes] → the single transaction rolls back, so the previous customer record, seller history, titles and `refreshed_at` stay.
- [Every title is written by its own upsert inside a transaction capped at 5 s] → a customer with many titles on a slow database link answers 500 without losing data; measure before raising the title limit.
- [An empty complete snapshot removes every covered title of the customer, and a removed title also leaves `billedReceivables` (billing, ranking and churn); the incremental synchronization does not bring it back unless it changes in the ERP] → accepted with the review (S3-40, D4): the ERP read is complete or fails (more than 3 pages raise `too_many_receivables`), and order submission reads the ERP again, so a wrong available credit does not pass on submission.
- [`preserve-former-seller-history` is implemented but not archived, and modifies three of the same requirements] → the deltas here are based on its text. It must be archived before this change, or its archive would drop `dataAsOf`.
- [Open PRs #53 and #54 touch `create-app.ts`, the Prisma schema, `openapi.json` and ADR numbers] → take the next free ADR number and resolve conflicts.

## Migration Plan

Additive `CREATE TABLE`; deploy back before web (the current web schema ignores the new field). Rollback: revert the code; the table can stay.
