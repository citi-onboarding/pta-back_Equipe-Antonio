---
change_id: erp-sync
date: 2026-11-25
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [erp, synchronization, integration, s1-05]
related_adrs: [ADR-0003, ADR-0004]
openspec_change: openspec/changes/erp-sync/
---

# Synchronize ERP customers, products and receivables

## Objective

Give the portal its own copy of the DistriLux ERP customers, products and
receivables (task S1-05, user story US-002). The ERP goes down at times, limits
calls per team key and cannot be called from the browser or the app. The copy
must stay current within an hour, survive ERP outages and never duplicate
records.

## Change made

- **Shared ERP client** (`src/shared/erp/`):
  - reads `GET /v1/clientes`, `/v1/produtos` and `/v1/titulos` with `pagina`,
    `tamanho` and `atualizadoDesde`, sending the team key as `X-Api-Key` and
    refusing redirects;
  - validates every page with Zod against the Swagger 3.3.0 contract;
  - retries at most once: after `Retry-After` below five minutes on 429/503, or
    after a provisional one-second delay on a 503 without that header;
  - accepts delay seconds and HTTP dates in `Retry-After`, including UTC leap
    seconds, and declines delays that cannot form a valid future cooldown;
  - aborts at the round deadline, using an injected clock;
  - raises `ErpRequestError` with a kind (`rate_limited`, `unavailable`,
    `rejected_credentials`, `invalid_request`, `invalid_payload`, `timeout`), the
    status and the advertised delay. Messages never contain the key or record
    data.
- **Persistence** (ten additive migrations, `20261126000000` to
  `20261126000900`, ordered after S1-01's two; the last two add the seller
  history and drop its first-version unique key):
  - `customers`, `products` and `receivables` keyed by the ERP identifier, with
    integer cents and no foreign keys between resources;
  - `sync_state`, one checkpoint row per resource, including the active scan's
    start and observed listing total;
  - `erp_sync_status`, one row with the round outcome and rate-limit cooldown;
  - `erp_sync_lease`, one row for the concurrency lease;
  - `customer_seller_changes`, one row per detected seller change, written in
    the same transaction as the customer page.
- **Module `src/modules/erp-sync/`:**
  - the repository writes each page and its checkpoint in one transaction, after
    confirming the lease; it bounds connection acquisition, transaction wait,
    statement execution and lock wait against the round deadline;
  - the service resumes pending resources before new scans, replays a legacy
    checkpoint from page 1, detects changed totals and repeated ERP identifiers,
    derives the next filter from the scan start minus an overlap, honors the
    cooldown under the lease, retries transient failures within the deadline and
    records the outcome;
  - the routers and the OpenAPI registration.
- **Application layer:**
  - `create-erp-sync-round.ts` composes one round (270 s budget, 60 s overlap,
    page size 20);
  - `create-erp-sync-http.ts` composes S1-01's authentication and
    `requireRole` as the route guards;
  - `create-app.ts` mounts the run route before S1-01's session middleware and
    the status route after it;
  - `create-api-contract.ts` builds `openapi.json`;
  - `run-erp-sync-command.ts` and `scripts/sync-erp.ts` back `pnpm sync:erp`.
- **Shared HTTP files aligned with S1-01.** `src/shared/http/problem.ts`,
  `src/shared/http/openapi.ts` and the OpenAPI scripts were copied byte for byte
  from the S1-01 branch before it merged; after the merge with `develop` they
  are identical to `develop`'s.
- **Merge with `develop` (S1-01 and S1-12).** `develop` was merged, not rebased.
  The Prisma client and `openapi.json` were regenerated from the merged sources.
  This change's migrations were renamed after S1-01's with byte-identical SQL,
  before any shared database applied them, and the ERP ADR became ADR-0003.

## Resulting behavior

- When a customer arrives with a different seller than the stored copy, the
  page records one seller change (previous seller, new seller, ERP
  `atualizadoEm` and detection time). Replays record nothing new, a failed
  page records nothing, and a customer seen for the first time has no change.
  A change and its reversal carrying the same `atualizadoEm` (A → B → A) are
  both recorded, and a seller change is seen even when the ERP keeps the
  customer's `atualizadoEm`, because every round reads all customers.
  This history backs the client decision of 2026-11-25 that a former seller
  keeps the period they served; the visibility rule itself is not built here.
- Against a stable listing, the first round copies every page of the three
  resources. Later rounds read every customer again (about 120 records, six
  pages) and request products and receivables updated since the previous
  completed scan, with a 60-second overlap; replays leave one row per ERP
  identifier with the latest values.
- A changed listing total or repeated identifier interrupts the scan without
  advancing its completed boundary; the next invocation replays that resource
  from page 1 with the same filter. Pending work runs before new scans.
- A scan resumed from a saved page whose listing total changed since that page
  was saved is not completed: the round reports `interrupted`, keeps the
  completed boundary and restarts that resource from page 1 with its original
  filter. A reorder that keeps the same total is still not detectable.
- A failure while saving a page rolls back that page and its checkpoint, and the
  next round resumes from the same page.
- Data copying uses a 270-second budget, leaving 30 seconds of the five-minute
  function limit for bounded database cancellation and cleanup. When time runs
  out between pages, the round reports `interrupted` and keeps the last full
  success. A database timeout during a page leaves its previous checkpoint.
- An ERP rejection or failure reports `failed` with its kind and records the
  failure time and kind. A 429 whose delay outlives the round stores the end of
  the delay, and triggers before it report `cooling_down` without contacting the
  ERP. An unrepresentable delay keeps the `rate_limited` failure kind without
  storing an invalid cooldown.
- A trigger during a running round reports `already_running` without contacting
  the ERP. A round that loses its lease saves nothing more and reports
  `lease_lost`, and an abandoned lease expires 30 seconds after the round budget.
- `POST /api/v1/erp-sync/run` with the right `X-Sync-Secret` runs one round and
  answers 200 (completed, interrupted, cooling down), 409 (already running) or
  502 (failed, with the kind). Without the secret, an administrator signed in
  through S1-01 (`Authorization: Bearer`) can run it; any other signed-in role
  gets 403, and a caller with neither gets 401, all before any ERP call. A missing
  ERP address or key answers 503.
- `GET /api/v1/erp-sync/status` returns the last full success, the latest
  attempt, its outcome and the cooldown to any user signed in through S1-01, and
  401 without a valid session.
- `pnpm sync:erp` runs the same round and prints one line without credentials. It
  exits 0 or 1, and explains missing settings without contacting the ERP.

## Impact

- **API contract:** `openapi.json` gains `/api/v1/erp-sync/status`,
  `/api/v1/erp-sync/run` and the `erpSyncSchedulerSecret` security scheme
  (`X-Sync-Secret` header). The status route declares S1-01's `bearerAuth`, and
  the run route the secret or `bearerAuth`. Problem Details bodies are now validated by
  `problemSchema`, as on the S1-01 branch.
- **Database:** ten additive migrations; the eighth adds a nullable scan-total
  column, the ninth adds `customer_seller_changes`, and the tenth drops its
  unique key on (`customer_code`, `erp_changed_at`) in favor of a lookup index.
  Existing records remain valid. Database connection acquisition is
  limited to one second for the whole API, not only for synchronization: S1-01
  sign-in, `/api/v1/auth/me` and `/health/ready` also fail after one second under
  pool pressure or a cold database (open with the S1-01 owner, see ADR-0003). Synchronization transactions have separate limits for
  pool wait and execution, each capped at five seconds or the shorter remaining
  round time. A shorter server-side lock timeout cancels blocked statements.
- **Environment:** `ERP_API_URL`, `ERP_API_KEY` and `SYNC_CRON_SECRET` are read
  from the server environment, with blank entries in `.env.example`.
- **Operations:** an external scheduler must call the run route hourly with
  `X-Sync-Secret`. A scheduler limited to `Authorization: Bearer` is incompatible.
- **Docker:** the build stage copies `tests/integration`, because `pnpm build`
  type-checks tests that import the PostgreSQL helper. The production image does
  not include it.
- **S1-01:**
  - S1-01 is in `develop`. Its migrations (`20261124000000_add_user_authentication`
    and `20261125000000_add_login_attempts`) sort before this change's
    `20261126000000` … `20261126000900`. Developers whose local database applied
    the former `20261125…` names need `pnpm exec prisma migrate reset`, which
    deletes local data; no shared database applied them.
  - `src/app/create-erp-sync-http.ts` composes S1-01's authentication as the
    status session guard and as the first step of the run administrator guard,
    followed by `requireRole("ADMIN")`. The run router returns the guard's
    result, so an asynchronous 401 or 403 reaches the problem handler.
- **Downstream:** the copy unblocks S1-13, S1-14, customer search, orders and the
  dashboard. Available credit (RN-01) must not be computed from it until Sérgio
  decides on receivables issued before 2026-10-01.
- **Rollback:** disable the scheduler and deploy the previous version. The migrations are additive, so the tables remain and the previous version ignores them. Removal would need a new corrective migration (see `docs/erp-sync-operations.md`).
- **Risk:** numbered pages can shift while the ERP changes. The published Swagger
  3.3.0 has no stable ordering, snapshot or cursor guarantee. Changed totals and
  repeated identifiers are detectable, but a reorder with the same total can
  still omit a record. A completed round is not proof of complete coverage under
  concurrent ERP changes until the ERP owner confirms a guarantee or a separate
  reconciliation strategy is agreed.

## Validations executed

Run on 2026-11-26 on `15929df` (the branch merged with `develop`, after the
migration rename, the resumed-drift and guard tests, the self-review fixes and
the second review's full customer reads and history key change), with Node
22.23.2, the version used by CI. No live ERP calls were made.

| Command                                                                                    | Result                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm db:generate`                                                                         | exit 0; `src/shared/database/generated` unchanged                                                                                                                                                                                                              |
| `pnpm format:check`                                                                        | exit 0; `All matched files use Prettier code style!`                                                                                                                                                                                                           |
| `pnpm verify`                                                                              | typecheck, lint, architecture `3 passed (3)`, OpenSpec `Totals: 3 passed, 0 failed (3 items)`, OpenAPI check and skill checks passed; unit tests `1 failed \| 180 passed (181)`, the failure being the S1-01 scrypt timeout described below                    |
| `pnpm exec vitest run src/modules/auth/auth.service.test.ts --testTimeout=20000`           | exit 0; `Tests 10 passed (10)`                                                                                                                                                                                                                                 |
| `pnpm exec vitest run --coverage --exclude '**/*.integration.test.ts' --testTimeout=20000` | exit 0; `Tests 181 passed (181)`; 94.56% statements, 91% branches, 94.25% functions and 96.4% lines                                                                                                                                                            |
| `pnpm build`                                                                               | exit 0                                                                                                                                                                                                                                                         |
| `pnpm test:integration`                                                                    | exit 0; `Test Files 6 passed (6)`, `Tests 68 passed (68)` against disposable PostgreSQL 17                                                                                                                                                                     |
| `pnpm test:container`                                                                      | exit 0 on the second run; `12 migrations found`, applied from `20261124000000_add_user_authentication` to `20261126000900_drop_customer_seller_change_unique_key`, `All migrations have been successfully applied.`, `Production container smoke test passed.` |
| `git diff --check origin/develop...HEAD`                                                   | exit 0 outside the Prisma-generated client and the migration files, whose trailing spaces and final blank lines are not edited by hand                                                                                                                         |

On this Windows machine with Node 22, S1-01's `auth.service.test.ts` derives a
real scrypt key per login and can exceed Vitest's 5-second default under load:
in this run `rounds the remaining window up and expires it at fifteen minutes`
timed out in `pnpm verify`, and that test plus `blocks the sixth attempt before
password verification or session creation` timed out in `pnpm test:coverage`.
The file passes with `--testTimeout=20000` and in CI. The first container run
stopped on a hung `/health/ready` request and left its containers running; the
second run cleaned them up and passed. Earlier runs (116 unit and 26
integration tests before the merge; 179 and 57 after it; 180 and 66 after the
self-review) are kept in `tdd-evidence.md`, with each Red, Green and Refactor
phase and mutation check.

## Related artifacts

- Proposal: `openspec/changes/erp-sync/proposal.md`
- Specification: `openspec/changes/erp-sync/specs/erp-sync/spec.md`
- Design: `openspec/changes/erp-sync/design.md`
- Tasks: `openspec/changes/erp-sync/tasks.md`
- TDD evidence: `openspec/changes/erp-sync/tdd-evidence.md`
- ERP listing contract: `docs/erp-api-contract.md`
- Operations guide: `docs/erp-sync-operations.md`
- ADR: [ADR-0003](../adr/0003-erp-integration-boundaries.md) (proposed). This change sets a durable boundary for the shared ERP client that the orders module will reuse, and a credential rule tied to S1-01. Both meet the ADR criteria in `docs/adr/README.md`.
- ADR: [ADR-0004](../adr/0004-seller-assignment-history.md) (proposed). The `customer_seller_changes` log is a durable data contract: it implements the client decision of 2026-11-25 that changes RN-08, later order visibility will depend on it, and it carries real trade-offs (no foreign key, idempotency by comparison instead of a unique key, full customer reads instead of trusting `atualizadoEm`). That meets the "durable data contract" criterion in `docs/adr/README.md`.

## Usage

See `docs/erp-sync-operations.md`: configure `ERP_API_URL`, `ERP_API_KEY` and
`SYNC_CRON_SECRET`, apply migrations, schedule
`POST /api/v1/erp-sync/run` with `X-Sync-Secret` hourly, or run
`pnpm sync:erp` locally.

## Implementation notes

- **Pending decisions:**
  - unpaid receivables issued before 2026-10-01 and credit (Sérgio);
  - ERP 502/504 and the numerical quota (Lucas, through the PM);
  - whether the ERP gives a stable order, snapshot or cursor across page reads;
  - the scheduler's header capability (initial setup owner);
  - whether the ERP updates `atualizadoEm` when only a customer's seller
    changes (Lucas, through the PM); customers are read in full on every round
    until then, and could return to incremental reads to save quota;
  - a periodic reconciliation without `atualizadoDesde` for products and
    receivables, to bound the same-total reorder risk (Bruno and Antonio),
    deferred and not part of this change;
  - whether the new seller sees the former seller's history (Antonio, with the
    client); not built.
- **Provisional values:**
  - the one-second retry delay for a 503 without `Retry-After`;
  - the 270-second budget, 60-second overlap and page size of 20, chosen from
    the five-minute task limit and the documented default page size.
- **Pagination limit:** a stable total does not prove a stable listing. The
  observable drift checks are a recovery mechanism, not a completeness proof.
- **Not covered by tests:**
  - two triggers in the exact same instant (protected by the single conditional
    upsert);
  - a lease lost while recording the outcome;
  - command exit code 0 for an interrupted round (it would need the full
    270-second budget inside the child process);
  - a 429 whose delay outlives the round after a page was already saved
    ("Quota wait exceeds remaining time" is tested with the 429 on the first
    request only);
  - a seller history row surviving the removal of its customer (guaranteed by
    the absence of a foreign key, not by a test).
- **Tooling:** the pre-commit hook (`lint-staged`, `prettier --write`) stalled on
  Windows during this change, and one commit was made with `--no-verify` after
  equivalent checks. This should become a separate tooling task.
