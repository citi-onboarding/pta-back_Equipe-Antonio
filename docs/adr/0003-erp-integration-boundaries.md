---
title: ADR-0003
status: proposed
date: 2026-11-25
owners: [Kaio Ruan da Silva Barros]
tags: [erp, integration, synchronization, security]
supersedes: null
superseded_by: null
---

# 0003: ERP integration boundaries: client retries, round coordination and scheduler credential

## Context

The DistriLux ERP is the system of record for customers, products, receivables
and orders. Its API, documented by a Swagger the team does not control, has these
constraints:

- it limits calls per team key, and the whole team shares one key;
- it answers 429 and 503 with `Retry-After`, and goes down at times;
- it cannot be called from browsers or the mobile app.

The portal API runs as short-lived serverless functions behind an external
hourly scheduler, and each invocation must return within five minutes.

Change `erp-sync` (task S1-05) introduced the first ERP integration: a shared
client in `src/shared/erp/` and a synchronization module. In sprint 2, the orders
module will reuse the same client to submit orders. Three decisions made here
outlive this change:

- who retries a failed ERP call;
- how separate invocations coordinate progress, rate limits and concurrency
  without a long-running process;
- how the scheduler proves its identity, given that S1-01 reserves
  `Authorization: Bearer` for user sessions on every `/api/v1` route.

## Decision

1. **Retry ownership.**
   - For listing (`GET`) calls, the shared ERP client retries at most once: after
     a `Retry-After` shorter than five minutes on 429 or 503, or after a short
     provisional delay on a 503 without that header.
   - Any further retry belongs to the caller, which knows its deadline.
   - When the client gives up, it raises a typed `ErpRequestError` with a failure
     kind, the HTTP status and any advertised delay. Messages never contain the
     team key or response bodies.
   - Every call accepts an absolute deadline and an injected clock, and aborts at
     the deadline as a `timeout` error.
   - Order submission (`POST`) is outside this retry rule. It must use a stable
     `Idempotency-Key` per logical order and reconcile an uncertain outcome before
     any new attempt.
   - 502 and 504, sent by the proxy in front of the ERP, count as unavailability
     for listings. For a future `POST /v1/pedidos`, a gateway error is an
     uncertain outcome, not a reason to retry.
2. **Round coordination in PostgreSQL.**
   - Synchronization state lives in the database, never in process memory:
     - a per-resource checkpoint (`sync_state`), written in the same transaction
       as the page it describes;
     - a single-row round status (`erp_sync_status`) holding the last full
       success, the latest outcome and the rate-limit cooldown;
     - a single-row lease (`erp_sync_lease`) taken by one conditional upsert.
   - Every page and outcome write first locks the lease row and confirms
     ownership.
   - The incremental filter advances from the scan start minus an overlap, never
     from record timestamps.
   - The database driver bounds connection acquisition to
     `DATABASE_CONNECTION_TIMEOUT_MS` (default 5 s; zero is rejected, because
     the driver reads it as no limit). Prisma `maxWait` also bounds the
     connection and `BEGIN` of each sync transaction (P2028). A sync
     operation uses no more than the remaining round time or five seconds, with
     Prisma transaction limits and transaction-local PostgreSQL statement and
     lock timeouts. Outcome recording and lease release receive a short cleanup
     window after the copying deadline.
3. **Scheduler credential.** The scheduler sends a dedicated secret in the
   `X-Sync-Secret` header, compared in constant time. The run route mounts before
   the session middleware. Without the secret, it delegates to the administrator
   guard. An unset secret accepts nobody.
4. **Round logs.** Every round logs its result. A failure logs its kind, error
   class, codes and HTTP status; an error message is logged only when the
   synchronization or the ERP client wrote it.

Future ERP integrations must keep these boundaries: one retry in the shared
client, typed failures for callers, and durable coordination in PostgreSQL. Any
other route the scheduler calls must also take a dedicated header, not
`Authorization`.

## Consequences

### Positive

- A short ERP blip is absorbed close to the call, while callers keep control of
  their own time budget and the shared quota is not multiplied by nested retries.
- Typed failures let the synchronization service persist cooldowns and let the
  orders module distinguish rejected requests from outages without parsing
  messages.
- Progress, cooldown and exclusivity survive function termination. An
  interrupted or abandoned round resumes or expires without manual cleanup, and
  two overlapping triggers cannot overwrite each other's checkpoints.
- The scheduler keeps working with S1-01, which is now in `develop`, and secrets
  never reach URLs or session parsing.

### Negative

- Each module that calls the ERP must implement its own recovery policy on top
  of the single retry.
- Three coordination tables and an interactive transaction per page add database
  round trips. The page size and the overlap must be tuned with real ERP
  behavior.
- The connection wait is one setting for the whole API, including S1-01
  sign-in, `/api/v1/auth/me` and `/health/ready`. It was fixed at one second;
  Antonio decided on 2026-11-26 to make it configurable, with a five-second
  default. Under pool pressure, P2028 and `timeout exceeded when trying to
connect` can still appear in the logs; the next round resumes from its last
  committed checkpoint.
- A long rate-limit delay blocks every resource, because the key is shared.
- The scheduler must support a custom header. A scheduler that can only send
  `Authorization: Bearer`, such as Vercel Cron, requires a new decision.
- Numbered pages can still shift while the ERP changes. The overlap reduces this
  risk but does not guarantee a snapshot.

## Alternatives considered

### Several client retries with exponential backoff

The shared client would need to know every caller's deadline. Retries in both the
client and the caller would multiply calls against the team quota. Rejected.

### No retry in the client

Every caller, including orders, would have to handle short outages itself, which
contradicts the S1-05 task. Rejected.

### In-process timers, cooldowns and locks

A serverless function does not survive between triggers, so a timer or an
in-memory cooldown would be lost. Rejected.

### PostgreSQL advisory locks instead of a lease table

A pooled serverless connection can be reused or dropped between statements, so
the lock would not reliably follow the round. Rejected.

### Lease and status in one table

The first round would have to invent an outcome before it had one. Rejected.

### Advancing the filter to the newest `atualizadoEm` seen

Records changed while pages shift during a scan could be skipped. Rejected.

### `Authorization: Bearer <secret>` or a secret in the query string

S1-01 parses `Authorization: Bearer` as a session token on every `/api/v1` route
and would reject the scheduler, and a query string reaches access logs. Rejected.

## References

- OpenSpec change: `openspec/changes/erp-sync/` (proposal, spec, design, tasks,
  TDD evidence)
- Change summary: `docs/changes/erp-sync.md`
- Operations guide: `docs/erp-sync-operations.md`
- ERP listing contract: `docs/erp-api-contract.md`
- S1-01 authentication, merged into `develop`:
  `src/modules/auth/auth.middleware.ts`, composed for these routes in
  `src/app/create-erp-sync-http.ts`
- Seller assignment history: [ADR-0004](0004-seller-assignment-history.md)
