## Context

The API runs in short-lived functions backed by PostgreSQL. The external scheduler owns the hourly cadence. The [listing contract](../../../docs/erp-api-contract.md) documents page numbers, modification timestamps and ERP identifiers. The current integration branch does not yet contain S1-01 authentication.

## Goals / Non-Goals

Keep the shared ERP transport reusable for future orders. Keep synchronization rules inside one module. The credit policy follow-up in [the proposal](proposal.md) can be resolved independently.

## Decisions

- Put the HTTP client, Zod response schemas and sanitized example fixtures under `src/shared/erp/`. Inject the transport, clock and waiting function so tests can exercise real request building, validation and retry behavior against simulated responses. Disable cross-origin redirects on authenticated calls.
- Compose the service, repository and router from `src/modules/erp-sync/` in the app layer. The CLI calls the same service. Use deadlines for network calls, database work and retry waits, reserving time to return before five minutes. On 429 or 503 respect Retry-After. Use bounded backoff for transient failures without an advertised delay. Reject invalid payloads, credentials and invalid parameters without advancing progress.
- Split retry ownership for listing requests (`GET`). The shared client retries at most once: after a `Retry-After` below five minutes on 429 or 503, or after a fixed provisional delay of one second on a 503 without that header. Every further attempt belongs to the service, which knows the round deadline and the persisted cooldown. When the client gives up, it raises a typed error with the failure kind (unavailable, rate limited, rejected credentials, invalid request or invalid payload), the HTTP status and any advertised delay. The service uses it to wait, stop and resume later, or record the failure. Error messages exclude the team key and record payloads. This policy does not cover order submission. `POST /v1/pedidos` keeps a stable `Idempotency-Key` and reconciles an uncertain outcome before trying again. Alternatives rejected:
  - Several client retries with exponential backoff. The shared client would need the round deadline, and retries in both layers could multiply calls against the team quota.
  - No client retry at all. This contradicts the S1-05 task and forces every future caller to handle short outages itself.
- Add unique ERP identifiers to `customers`, `products` and `receivables`. Upsert each validated page and update its `sync_state` checkpoint in one transaction. Preserve amounts as integer cents. Store a completed incremental lower bound separately from the active resource, filter and next page. Advance the completed bound only after all pages for that resource commit. Use the round start with an overlap when deriving the next lower bound so changes at the boundary can be replayed. Update the public success time only after all three resources finish.
- Coordinate concurrent triggers with a database lease and verify ownership on each checkpoint write. Persist a rate-limit cooldown for the shared key so an early invocation cannot retry during Retry-After. A timer in the API process would not survive function termination.
- Mount `GET /api/v1/erp-sync/status` behind the session guard. Mount `POST /api/v1/erp-sync/run` with scheduler-secret or ADMIN authorization. Until S1-01 lands, fail closed for session-based access and allow only the configured scheduler credential to start a round. Reuse S1-01 through app composition once available. Agree the scheduler header with its provisioning configuration before wiring the route. Generate OpenAPI from the route schemas. Keep credentials and record payloads out of logs and responses.

## Risks / Trade-offs

- Numbered pages can shift during a changing result set. A persisted page number alone cannot guarantee a snapshot. Exercise replay with updates between pages and rehearse reconciliation from the prior completed bound before relying on the copy for credit decisions.
- The listing contract does not specify a numerical request quota. Honor actual rate-limit responses and keep the deadline independent of any assumed quota.
- PostgreSQL writes and network retries consume the same time budget. Test cancellation and late failures with a controlled clock and persistence faults.
- The one-second delay for a 503 without `Retry-After` is a provisional technical choice, not a business rule. The round deadline still bounds it. Revisit it if the ERP owner documents outage behavior.
- The client does not yet bound the time of a single request, so a hung response could consume the whole round. A per-request deadline belongs to the recovery slice.

## Migration Plan

Apply additive migrations before enabling the scheduler. Configure ERP_API_URL, ERP_API_KEY and SYNC_CRON_SECRET server-side and document blank entries in .env.example. Verify the initial run and status before enabling hourly calls. For rollback, disable the trigger and revert the service deployment, preserving synchronized data and checkpoints.

## Open Questions

**Deferred credit policy (owner: Sérgio).** Confirm the treatment and authoritative source of unpaid installments issued before 2026-10-01 before implementing credit calculations. The ERP copy can be delivered and tested with the published listings.

**Gateway errors (owner: Lucas, through the PM).** The listing contract documents 503 for unavailability but not 502 or 504, which hosting proxies may return during short outages. Until the ERP owner answers, the client treats them as failures without a retry. The service records the failure, and the next scheduled round tries again.
