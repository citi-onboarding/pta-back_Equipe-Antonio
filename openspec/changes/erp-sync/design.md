## Context

The API runs in short-lived functions backed by PostgreSQL. The external scheduler owns the hourly cadence. The [listing contract](../../../docs/erp-api-contract.md) documents page numbers, modification timestamps and ERP identifiers. The current integration branch does not yet contain S1-01 authentication. The Prisma schema has no models and no migrations on `develop`.

## Goals / Non-Goals

Keep the shared ERP transport reusable for future orders. Keep synchronization rules inside one module. The credit policy follow-up in [the proposal](proposal.md) can be resolved independently.

## Decisions

- Put the HTTP client, Zod response schemas and sanitized example fixtures under `src/shared/erp/`. Inject the transport, clock and waiting function so tests can exercise real request building, validation and retry behavior against simulated responses. Disable cross-origin redirects on authenticated calls.
- Compose the service, repository and router from `src/modules/erp-sync/` in the app layer. The CLI calls the same service. Use deadlines for network calls, database work and retry waits, reserving time to return before five minutes. On 429 or 503 respect Retry-After. Use bounded backoff for transient failures without an advertised delay. Reject invalid payloads, credentials and invalid parameters without advancing progress.
- Split retry ownership for listing requests (`GET`). The shared client retries at most once: after a `Retry-After` below five minutes on 429 or 503, or after a fixed provisional delay of one second on a 503 without that header. Every further attempt belongs to the service, which knows the round deadline and the persisted cooldown. When the client gives up, it raises a typed error with the failure kind (unavailable, rate limited, rejected credentials, invalid request or invalid payload), the HTTP status and any advertised delay. The service uses it to wait, stop and resume later, or record the failure. Error messages exclude the team key and record payloads. This policy does not cover order submission. `POST /v1/pedidos` keeps a stable `Idempotency-Key` and reconciles an uncertain outcome before trying again. Alternatives rejected:
  - Several client retries with exponential backoff. The shared client would need the round deadline, and retries in both layers could multiply calls against the team quota.
  - No client retry at all. This contradicts the S1-05 task and forces every future caller to handle short outages itself.
- Add unique ERP identifiers to `customers`, `products` and `receivables`. Upsert each validated page and update its `sync_state` checkpoint in one transaction. Preserve amounts as integer cents. Store a completed incremental lower bound separately from the active resource, filter and next page. Advance the completed bound only after all pages for that resource commit. Use the round start with an overlap when deriving the next lower bound so changes at the boundary can be replayed. Update the public success time only after all three resources finish.
- Store the copy in English snake_case tables mapped from the ERP fields, following the convention used by S1-01:
  - `customers`: unique `erp_code` (`codigo`), company name, CNPJ, city, state, segment, `credit_limit_cents`, seller code, `registered_on`, status (`ATIVO`, `BLOQUEADO`, `INATIVO`) and `erp_updated_at`.
  - `products`: unique `erp_code`, description, category, unit, `list_price_cents`, `active` and `erp_updated_at`.
  - `receivables`: unique `erp_number` (`numero`), `customer_code`, `erp_order_number`, installment, `amount_cents`, `issued_on`, `due_on`, nullable `paid_on`, status (`PAGO`, `EM_ABERTO`, `VENCIDO`) and `erp_updated_at`.
  - `sync_state`: one row per resource (`customers`, `products`, `receivables`). `updated_since` is the filter of the scan in progress, `next_page` the next page to request, `active_started_at` the start of the scan in progress, and `completed_since` the lower bound of the last completed scan. Lease, cooldown and last-success columns arrive in their own additive migrations.

  Calendar dates use `date`, and ERP modification times use `timestamptz`. Cents fit `integer`, because the largest documented credit limit is about 60 million cents. Receivables keep the customer code without a foreign key, because a partial round can store a title before its customer. Each repository write upserts by the ERP identifier and replaces every copied field. Alternatives rejected:
  - Storing raw ERP JSON. It would hide type errors until read time and complicate queries for credit and dashboards.
  - Foreign keys to customers. They would make page order between resources a correctness requirement.

- Run a round as customers, then products, then receivables. For each resource, the service reads its `sync_state` row and requests pages from `next_page` with the stored filter. Each page is written with the checkpoint for the following page. After the last page, the next filter becomes the scan start minus a configurable overlap, and `next_page` returns to 1. A failed or interrupted page leaves the previous checkpoint, so a new service instance resumes from the same page. The service passes the absolute round deadline to the client and checks it between pages. Alternatives rejected:
  - Advancing the filter to the newest `atualizadoEm` seen. Records changed during the scan could be skipped when pages shift.
  - Running the three resources in parallel. It would multiply calls against the shared quota and complicate resume.
- Keep the round outcome in a single-row `erp_sync_status` table: `last_succeeded_at`, `last_attempt_at`, `last_outcome` (`completed`, `interrupted`, `failed`), `last_failure_kind` and `cooldown_until`. A round reports `completed`, `interrupted`, `failed` with the failure kind, or `cooling_down` with the cooldown end. `last_succeeded_at` changes only when all three resources finish. A rate-limit failure stores `cooldown_until` from the advertised delay, and a trigger before it makes no ERP request. Errors other than `ErpRequestError` are recorded as `unexpected`. Only kinds and times are stored, never messages, credentials or record data. Alternatives rejected:
  - A table of past runs. Run history belongs to S1-13.
  - Keeping the cooldown in memory. A serverless function does not survive between triggers.
- Bound each listing call by the round deadline. The client aborts the request and the body read with an `AbortSignal` at the deadline and refuses to start a call after it. This closes the hung-response risk at the client boundary. The abort raises `ErpRequestError` with the `timeout` kind, and the client reads the same injected clock as the service.
- Test persistence against a disposable PostgreSQL 17 container started with Testcontainers. The suite applies the committed migrations with `prisma migrate deploy` before it runs, so migrations are exercised exactly as deployed.
- Coordinate concurrent triggers with a single-row `erp_sync_lease` table (`owner`, `expires_at`). A round takes the lease with one conditional upsert that succeeds only when no lease exists or the current one has expired. The lease lasts the round budget plus a margin. Every page write and the outcome record run in a transaction that first locks the lease row and confirms the same owner and an unexpired lease. If the check fails, the page rolls back and the round reports `failed` with the `lease_lost` kind without touching the status. A trigger that finds a live lease makes no ERP request and reports `already_running`. The round releases its own lease at the end. Alternatives rejected:
  - Storing the lease in `erp_sync_status`. The first round would have to invent an outcome before it had one.
  - PostgreSQL advisory locks. A pooled serverless connection can be reused or dropped between statements, so the lock would not reliably follow the round.
- Persist a rate-limit cooldown for the shared key so an early invocation cannot retry during Retry-After. A timer in the API process would not survive function termination.
- Provide `pnpm sync:erp` as `node --import tsx scripts/sync-erp.ts`. The script loads `.env`, opens the database, calls the same `createErpSyncRound` composition used by the HTTP route, prints one result line and always disconnects. Exit code 0 means completed, interrupted (run it again to resume) or cooling down; 1 means failed, already running or not configured. The command is meant for operators on a development or administration machine, not for the production image, which has no `tsx`.
- Mount `GET /api/v1/erp-sync/status` behind an injected session guard. Mount `POST /api/v1/erp-sync/run` with scheduler-secret or ADMIN authorization. The scheduler sends the secret in `X-Sync-Secret`, compared in constant time through SHA-256 digests. An unset `SYNC_CRON_SECRET` matches nothing. The run route mounts before the session middleware, and without a valid secret it delegates to an injected administrator guard. Until S1-01 lands, the session guard denies every request with 401 and no administrator guard exists, so only the scheduler can start a round. The router maps round results to HTTP: completed, interrupted and cooling down → 200; already running → 409; failed → 502 with the kind. A missing ERP address or key → 503 before any ERP call. The OpenAPI contract is assembled in `src/app/create-api-contract.ts`, following the S1-01 branch so that both merge cleanly. Alternatives rejected:
  - `Authorization: Bearer <secret>`. S1-01 reads that header as a session token on every `/api/v1` route and would reject the scheduler.
  - A query-string secret. URLs reach access logs. Generate OpenAPI from the route schemas. Keep credentials and record payloads out of logs and responses.

## Risks / Trade-offs

- Numbered pages can shift during a changing result set. A persisted page number alone cannot guarantee a snapshot. Exercise replay with updates between pages and rehearse reconciliation from the prior completed bound before relying on the copy for credit decisions.
- The listing contract does not specify a numerical request quota. Honor actual rate-limit responses and keep the deadline independent of any assumed quota.
- PostgreSQL writes and network retries consume the same time budget. Test cancellation and late failures with a controlled clock and persistence faults.
- The one-second delay for a 503 without `Retry-After` is a provisional technical choice, not a business rule. The round deadline still bounds it. Revisit it if the ERP owner documents outage behavior.
- A long rate-limit delay blocks every resource until it ends, because the team key is shared. A round that is skipped during the cooldown is not recorded as an attempt, so the status keeps the failure that caused it.
- `develop` has no migrations yet, and the unmerged S1-01 branch adds `20261124000000_add_user_authentication`. This change uses later, additive migrations, and S1-01 should merge first. If this change merges first, rehearse `prisma migrate deploy` with both migrations before release.
- The generated Prisma client is committed, and S1-01 also regenerates it. Whoever merges second resolves `schema.prisma` and runs `pnpm db:generate` instead of editing generated files.

## Migration Plan

Apply additive migrations before enabling the scheduler. Configure ERP_API_URL, ERP_API_KEY and SYNC_CRON_SECRET server-side and document blank entries in .env.example. Verify the initial run and status before enabling hourly calls. For rollback, disable the trigger and revert the service deployment, preserving synchronized data and checkpoints.

## Open Questions

**Deferred credit policy (owner: Sérgio).** Confirm the treatment and authoritative source of unpaid installments issued before 2026-10-01 before implementing credit calculations. The ERP copy can be delivered and tested with the published listings.

**Gateway errors (owner: Lucas, through the PM).** The listing contract documents 503 for unavailability but not 502 or 504, which hosting proxies may return during short outages. Until the ERP owner answers, the client treats them as failures without a retry. The service records the failure, and the next scheduled round tries again.
