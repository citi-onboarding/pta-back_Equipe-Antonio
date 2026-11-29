## Why

`erp_sync_status` keeps only the latest synchronization result, so nobody can tell afterwards when a round ran, how many records it read or why it failed. PRD US-002 requires that "the failure is recorded", and PRD §4.2 lets the administrator see the synchronization log. DocuData task S1-13 asks for one record per round, which an administrator can read when someone asks why a value did not update.

## What Changes

- Every round that actually starts, whether the scheduler, an administrator or the local command triggered it, keeps a run record. The record holds its kind, start and end time, result, records read per resource, rate-limit waits, outage retries and a fixed failure code. Run records are kept; a new round never replaces one.
- A round that cannot create its run record makes no ERP request and fails, so no round goes unrecorded.
- A run record left open by a crashed round, or by a round that lost its turn, is closed by the next round that starts.
- An administrator reads run records, newest first and paginated, through a new route: `GET /api/v1/erp-sync/runs`. Other roles and anonymous callers are refused, and the scheduler secret does not grant access.
- The record kind can already say `history_load`, for the S2 legacy-data load, which this change does not implement.
- Non-goals: the S2 history load and its pending-item details; a screen, alerts or metrics; record retention or deletion; backfilling rounds that ran before this change; changes to paging, retry, checkpoint, cooldown or lease behavior; changes to `GET /api/v1/erp-sync/status` or `POST /api/v1/erp-sync/run`.

Decisions D1–D6 were taken by Kaio on 2026-11-28 (S1-13 task file), and Kaio and Antonio review the task (D7).

## Capabilities

### New Capabilities

### Modified Capabilities

- `erp-sync`: adds requirements for the per-round run record and the administrator's run history. The capability is introduced by the pending `erp-sync` change, and no existing requirement text changes.

## Impact

- **Database:** one additive migration that creates the `sync_runs` table and its two enums. Existing tables are untouched, so the previous release keeps working against the migrated schema.
- **API:** adds the `GET /api/v1/erp-sync/runs` route, with Zod query and response schemas. The generated `openapi.json` is updated, and the existing routes keep their contracts.
- **Shared ERP client:** an optional retry observer, so the waits the client performs on its own are counted. Retry behavior does not change.
- **Security:** only the ADMIN role, checked on the server. A record holds no ERP key, secret, token, header, response body, exception message or customer data. Only fixed codes and counts are stored.
- **Observability:** existing round logs are unchanged. The run history is the new operational trail.
- **Documentation:** update `docs/erp-sync-operations.md` and add `docs/changes/record-erp-sync-runs.md`. The need for an ADR is assessed at close.
