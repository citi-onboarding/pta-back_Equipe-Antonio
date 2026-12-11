# Operating the ERP synchronization

The API keeps a local copy of ERP customers, products and receivables. This guide
covers configuration, scheduling, the local command and recovery. The behavior
contract lives in `openspec/specs/erp-sync/spec.md`, and the ERP listing contract in
[`erp-api-contract.md`](erp-api-contract.md).

## Configuration

Set these variables in the server environment only. Never commit them, place them
in the web or mobile apps, or paste them into chats or screenshots.

| Variable                         | Purpose                                                                                                                          |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `ERP_API_URL`                    | ERP base URL, for example `https://pta-erp-api.onrender.com`; `https` only, except `localhost`, `127.0.0.1` and `[::1]`; no path |
| `ERP_API_KEY`                    | Team key sent to the ERP as `X-Api-Key`                                                                                          |
| `SYNC_CRON_SECRET`               | Secret the scheduler sends as `X-Sync-Secret`; at least 32 random characters                                                     |
| `DATABASE_CONNECTION_TIMEOUT_MS` | Wait for a database connection, for the whole API; positive integer, default 5000                                                |

Generate a scheduler secret with
`node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`.
A server with a shorter secret or a plain `http` ERP address does not start.

Order submission (S2-05) uses the same ERP address and key and creates real
orders in that ERP only with `ERP_ORDER_WRITES=on` (default `off`, ADR-0021). The
server refuses to start with `on` and any of `ERP_API_URL`, `ERP_API_KEY` or
`ORDER_PRICE_QUOTE_SECRET` missing, and logs at startup, at `info` with
`code: "ERP_ORDER_WRITES"`, whether the writes are on. With `off`, submit and
retry answer `503` and nothing reaches the ERP. The order detail
(`GET /api/v1/orders/{id}`) states the switch in `submissionEnabled`, which the
web uses to offer send and retry, so turning submission on needs only this
variable and a restart. Each retry also reads pages of
`GET /v1/pedidos` from the same quota as the synchronization: from the end,
back to the first entry of the order into `SENDING` less 10 minutes, or every
page when the pages read leave a doubt. Each search
that ends logs, at `info`, `code: "ORDER_ERP_SEARCH_PAGES"` with `pages` and
`durationMs` (no reference, no body): it shows the search growing toward its
15-second deadline.

**Do not set `ERP_ORDER_WRITES=on` in production** until the ERP owner has
confirmed the default order of `GET /v1/pedidos` and a full read of several
pages has been made as proof. The search reads from the end with the anchor of
the order (review item 35.1(b)), but a listing out of order sends it back to
every page, which stops fitting its deadline as the ERP grows, and every retry
then ends in `SEND_ERROR`. An error log with `code: "ORDER_ERP_SEARCH_MISSED"`
(order id and ERP number only) means the ERP answered with an order created
before the anchor: check that order in the ERP and the listing order.

With `ERP_API_URL` or `ERP_API_KEY` missing, the run route answers `503` and the
local command exits with code 1 without contacting the ERP. With
`SYNC_CRON_SECRET` unset, no scheduler call is accepted.

Apply migrations before the first round: `pnpm db:migrate:deploy`, or the
`migration` image target used by Docker Compose.

## Scheduler cadence

Configure the external scheduler to call the following endpoint every 30 minutes:

```http
POST /api/v1/erp-sync/run
X-Sync-Secret: <SYNC_CRON_SECRET>
```

The secret travels in `X-Sync-Secret`, never in `Authorization` or in the URL.
After S1-01, `Authorization: Bearer` carries user sessions on every `/api/v1`
route. A scheduler that can only send `Authorization: Bearer` (for example Vercel
Cron) needs a design change before use.

An administrator signed in through S1-01 can also start a round without the
secret, by sending the session as `Authorization: Bearer <token>`. Any other
signed-in role gets `403`. Administrator sessions share a five-minute interval
between round starts. An early session trigger returns `429` with the remaining
seconds in `Retry-After`. Scheduler and CLI triggers follow the existing cadence
and lease rules.

| HTTP  | Body `status`            | Meaning                                            |
| ----- | ------------------------ | -------------------------------------------------- |
| `200` | `completed`              | All three resources finished; freshness updated    |
| `200` | `interrupted`            | The 270 s budget ended; the next call resumes      |
| `200` | `cooling_down` + `until` | The ERP rate limit is active; no ERP call was made |
| `409` | `already_running`        | A round or a customer refresh holds the lease      |
| `502` | `failed` + `kind`        | The round failed; progress already saved is kept   |
| `401` | Problem Details          | Missing or wrong secret, and no valid session      |
| `403` | Problem Details          | Signed-in user without the `ADMIN` role, no secret |
| `503` | Problem Details          | ERP address or key missing                         |
| `500` | Problem Details          | Unexpected fault; see Logs for the `requestId`     |

Failure kinds: `rate_limited`, `unavailable`, `rejected_credentials`,
`invalid_request`, `invalid_payload`, `timeout`, `unexpected` and `lease_lost`.
HTTP 502 and 504 from the ERP host count as `unavailable` and are retried within
the round.

`timeout` means the 270 s budget ended during an ERP request for a resource that
had saved no page in that round. A listing that stopped answering shows up this
way. A single occurrence can also be a slow ERP: the budget cut the first request
of a resource after other resources were saved.

## Manual customer refresh

`POST /api/v1/customers/{code}/refresh` writes one customer and its titles with
the synchronization's own writers, under the same lease, for at most 60 s. It
changes no checkpoint or run record. When the ERP answers it `429` with
`Retry-After`, it records that wait in `cooldown_until` (extended, never
shortened, at most 5 minutes), so no refresh calls the ERP until it ends and a
round triggered within that wait answers `cooling_down` without calling the ERP.
A trigger that arrives while a refresh holds the lease answers
`409 already_running` without calling the ERP, so **that round is skipped**. The trigger runs every 30 minutes, so a skipped round leaves other
data about 1 hour old at worst, within the 1 hour of US-002.

Each user can start at most five refreshes per rolling minute. A request above
that limit receives `429` with `Retry-After` before it takes the lease or makes
any ERP request, so repeated clicks never make a round skip.

Under `module: "customer-refresh"` the API logs, at `warn`:

| `code`                                   | When                                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| `CUSTOMER_REFRESH_ERP_FAILED`            | An ERP read failed (`read`, `kind`, `status`, `page`); answer 503      |
| `CUSTOMER_REFRESH_TURN_NOT_RELEASED`     | The lease was not released; it expires within 60 s                     |
| `CUSTOMER_REFRESH_COOLDOWN_NOT_RECORDED` | The ERP's wait after a `429` was not recorded; the answer is still 503 |

## Logs

Logs are JSON lines: the Railway logs for the server, and stderr for
`pnpm sync:erp`.

| `event`                | When                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `round_finished`       | The round completed, was interrupted, was skipped in a cooldown or found another round running |
| `round_failed`         | The round failed                                                                               |
| `round_error`          | An error was raised before the round had a result                                              |
| `lease_release_failed` | The result stands, but the lease was not released; it expires on its own                       |

Fields: `status`, `until`, `kind`, `durationMs`, `errorName`, `errorCode`,
`causeCode`, `httpStatus` and `message`. The team key, the scheduler secret,
record data and database error messages are never written in these events. One
limit: when a round raises before it has a result (`round_error`), the API's
global error handler also logs the original error of the `POST /run` request,
message included.

A `500` with a `requestId` on any of these routes: search the log for that
`requestId` and the fixed message `A response did not match its schema.` (the
body broke its schema; the log line carries no body).

A `SIGTERM` from Railway can cut a round short. This is safe: the page in
progress rolls back and the next round resumes.

## Order count (monthly metrics)

After a round finishes the three listings, it counts the orders the ERP lists,
per Recife month, for the manager metrics (S3-19). This costs extra reads of
`GET /v1/pedidos`:

- The first round only reads page 1 and the last page, to fix where counting
  starts. Nothing before that point is counted: there is no backfill.
- Every later round reads at most 5 pages of 50 orders, going forward from the
  saved position, which is the page that holds the last counted order. It goes
  on to the next page only when the listing reports it. When the listing has no
  new orders, it reads one page again. With the production schedule of one round every 30 minutes, this is at most 10 extra reads per hour, and at least one read per round.
- The step runs after the round outcome is decided, with a deadline 5 seconds
  before the round's. It is skipped, and the round result does not change, when
  less than 20 seconds of its budget remain, when the round already waited for a 429,
  when the ERP refuses or times out the page, or when the database fails during
  the step. The next round tries again.
- A page whose order numbers do not increase, or whose creation times go back,
  is not counted. The months it could affect get the reason
  `erp_order_listing_unordered`. An order without a valid creation time is not
  counted and flags its month with `erp_order_date_missing`.

Log lines (fixed codes, no order data): `ERP_ORDER_COUNT_ADVANCED` with `pages`
and `rows`, and `ERP_ORDER_COUNT_SKIPPED` with a `reason` of `rate_limited`,
`deadline_near`, `erp_error`, `storage_error` or
`erp_order_listing_unordered`.

Recovery of an unordered listing: the count stops on the same page every round
and logs `ERP_ORDER_COUNT_SKIPPED` with `erp_order_listing_unordered`. Once the
ERP listing is fixed, an operator deletes the row of `erp_order_count_state`
(`DELETE FROM erp_order_count_state WHERE id = 1`). The next round sets a new
starting point at the end of the listing and counts forward from there, so
orders created in between are not counted. The months flagged before the reset
keep their reason and stay partial; the months after it start clean.

## Freshness status

`GET /api/v1/erp-sync/status` returns `lastSucceededAt`, `lastAttemptAt`,
`lastOutcome`, `lastFailureKind` and `cooldownUntil` to any user signed in
through S1-01 (`Authorization: Bearer <token>`), whatever the role. Without a
valid session it answers `401`.

## Run history

Each round that starts keeps one record in `sync_runs`: the scheduler, an administrator and `pnpm sync:erp` all count. A round starts when it holds the lease and finds no cooldown. Triggers that report `cooling_down` or `already_running`, or that answer 503 because the ERP is not configured, leave no record. The behavior contract is in `openspec/specs/erp-sync/spec.md` (requirements "Run record for every started round" and "Run history for administrators").

`GET /api/v1/erp-sync/runs` lists the records newest first, for the ADMIN role only.

- **Parameters:** `page` (from 1, default 1) and `pageSize` (1 to 100, default 20).
- **Response:** `items`, `page`, `pageSize` and `total`.
- **Refusals:** other roles get `403`. A missing, invalid or expired session gets `401`, and so does the scheduler secret alone. Invalid paging gets `400`.

Each item carries:

| Field                  | Meaning                                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`                 | `erp_sync`; `history_load` is reserved for the S2 legacy data load                                                                      |
| `startedAt`, `endedAt` | UTC ISO 8601; `endedAt` is `null` while the round runs                                                                                  |
| `result`               | `running`, `completed`, `interrupted` or `failed`                                                                                       |
| `failureKind`          | Fixed code: an ERP failure kind (`rate_limited`, `unavailable`, `rejected_credentials`, …), `unexpected`, or `abandoned` (see Recovery) |
| `failureHttpStatus`    | The ERP's HTTP status when it answered, otherwise `null`                                                                                |
| `recordsSaved`         | Records the round saved per resource and in total; a discarded or failed page does not count                                            |
| `rateLimitWaits`       | Waits on 429, counting the ERP client's own single retry; a round "completed with a wait" shows `completed` with a value above zero     |
| `outageRetries`        | Retries after a 502, 503, 504 or a network failure, counting the client's own retry                                                     |

A record never stores the team key, the scheduler secret, tokens, headers, ERP bodies, exception messages or synchronized data.

## Local command

```bash
pnpm sync:erp
```

The command loads `.env`, runs the same round as the scheduler route, prints one
line and disconnects. It exits with 0 for completed, interrupted or cooling down,
and with 1 for failed, already running or not configured. It needs `tsx` and is
meant for development or administration machines, not for the production image.

## Recovery

- **Interrupted or failed round:** run it again, or wait for the next trigger. Each
  page was saved together with its checkpoint, so the next round resumes from the
  first unsaved page. A pending resource is resumed before new scans of the other
  resources. If the ERP changed the listing total or repeated an identifier,
  that resource is replayed from page 1 with its original incremental filter.
- **Database wait or lock timeout:** the current page transaction rolls back and
  its prior checkpoint remains. Check PostgreSQL availability or contention and
  trigger the next round after it clears. The driver limits connection waits to
  `DATABASE_CONNECTION_TIMEOUT_MS` (default 5 s); each sync transaction has separate pool-wait and execution limits,
  each capped at five seconds or the shorter time left in the round. Blocked
  locks receive a shorter server-side limit.
- **Rate limit:** rounds are skipped until `cooldownUntil`; nothing to do.
  `Retry-After` accepts delay seconds or a valid HTTP date. An impossible delay
  is reported as `rate_limited` without storing an invalid cooldown; investigate
  repeated impossible values with the ERP owner. A cooldown lasts at most 24
  hours. To clear a wrong one, whoever operates the database runs
  `UPDATE erp_sync_status SET cooldown_until = NULL WHERE id = 1;`.
- **`rejected_credentials`:** ask Lucas, through the PM, to confirm or rotate the
  team key, then update `ERP_API_KEY`.
- **`already_running` after a crash:** the lease expires 30 s after the round
  budget (300 s in total). Then a new trigger proceeds on its own.
- **A run record stuck in `running`:** its round crashed, lost its lease or
  could not record its result. The next round that starts closes it as
  `interrupted` with `failureKind` `abandoned`, and its `endedAt` is the time it
  was closed. If no round runs, the record stays `running`: check the scheduler.
- **A round that cannot open its run record:** it makes no ERP request and
  fails as `unexpected`, as shown in `/status`. Check PostgreSQL, then trigger
  again.
- **Full reload of one resource:** delete its row in `sync_state`. The next round
  reads every page again, and the upserts do not duplicate records. Customers
  are already read in full on every round.

## Rollback

1. Disable the scheduler call to `POST /api/v1/erp-sync/run`.
2. Deploy the previous application version. The synchronization migrations only add tables, so the previous version runs beside them unchanged.
3. Keep the tables: they hold the copy, checkpoints, status, lease, the seller change history (`customer_seller_changes`) and the run history (`sync_runs`) for a later redeploy. A version before S1-13 ignores `sync_runs`. Removing them, if ever required, needs a new corrective migration, never an edit to an applied one.

## Open points

- Whether unpaid receivables issued before 2026-10-01 count toward credit is open
  with Sérgio. The ERP lists titles issued since that date only.
- The numerical quota per key is open with Lucas, through the PM.
- Swagger 3.3.0 does not document a stable ordering, snapshot or cursor for the
  paginated listings. The sync detects changed totals and repeated identifiers,
  but an unchanged total can still hide an omitted record during concurrent
  changes. Confirm the listing guarantee with the ERP owner before relying on a
  completed round as proof of complete coverage.
- Every round reads all customers (about 120 records, six pages) without
  `atualizadoDesde`, so seller changes reach `customer_seller_changes` even if
  the ERP keeps the customer's `atualizadoEm`. Products and receivables stay
  incremental. Whether the ERP updates `atualizadoEm` with the seller is open
  with Lucas, through the PM; if it does, customers could return to incremental
  reads to save quota.

## Daily triage PDF purge

After the S3-15 deployment, Antonio configures the external scheduler to call once per day:

```http
POST /api/v1/document-triage/purge-expired
X-Sync-Secret: <SYNC_CRON_SECRET>
```

Use the same server-side `SYNC_CRON_SECRET` as ERP synchronization. No user
session role can start this operation. A missing, wrong or unconfigured secret
returns 401 without touching documents. A successful call returns `200` with
`{"purged": <count>}`. The local operator command is `pnpm triage:purge`; it
requires the database configuration and does not require the HTTP secret.

The purge clears PDF bytes, printed line text from PDF order imports and the PDF
excerpts of pending or discarded contract proposals at or after each document's
`delete_after` deadline
and replaces its filename with `apagado`. It keeps the triage result, steps,
and AI execution cost. Repeating the call is safe; an already purged document
does not add to the next count. An expired document awaiting the daily purge is
not downloadable. After purge, the authorized list and detail show the triage
with filename `apagado`, and the file route answers 410 with `O arquivo foi
apagado depois de 90 dias`.

The `Expired triage PDFs purged` log event carries only `purged` and `at` (UTC
ISO timestamp) from the operation; it never includes document IDs, filenames,
content or the secret. The ordinary HTTP access log records the route without
document identifiers. A failure leaves the current database batch rolled back;
retry the command or let the next daily call resume. A failed scheduled call
answers 500 and logs `Expired triage PDF purge failed` with only
`code: "TRIAGE_PURGE_FAILED"` and `at`, never the error or any document data;
investigate when it appears or when a day has neither purge event. Check PostgreSQL and the
scheduled request if the count unexpectedly stays zero. Historical database
backups remain subject to the provider's retention policy.

For rollback, disable this scheduler call and deploy the previous application.
Already cleared PDF bytes cannot be restored by application rollback. Keep the
triage and AI execution tables; the purge does not remove rows or migrations.

## Document triage upload errors

`POST /api/v1/document-triage` returns `500` Problem Details when a result
assembled by the server fails its response schema. Look for
`TRIAGE_RESULT_SCHEMA_INVALID` under `document-triage`. The diagnostic records
the document ID and schema field paths. It omits field values, PDF content and
names, provider responses, and credentials. The document is marked failed
without a business result. Provider refusals and other ordinary analysis
failures still return `201` with a failed result.

If triage is unavailable, authorized uploads receive `503` after the server
discards the body without opening or storing the PDF. The total body limit is
10,065,536 bytes, including multipart framing. A larger body receives `413`.

When a new upload checks the AI spending limit, it recovers runs that have
remained running for more than ten minutes without recorded activity. The run
is marked `failed` with `abandoned`, and its processing document shows
“A análise foi interrompida”. The reservation is released and recorded usage
still counts. If a late response arrives and its usage cannot be recorded, the
existing protection for uncounted usage retains a conservative hold without
reopening the abandoned run. An administrator can inspect the run and spending totals at
`GET /api/v1/agent-runs`. The recovery runs on admission and requires no manual
reset.
