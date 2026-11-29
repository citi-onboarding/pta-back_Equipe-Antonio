---
change_id: record-erp-sync-runs
date: 2026-11-28
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [erp-sync, migration, admin]
related_adrs: [ADR-0003, ADR-0006]
openspec_change: openspec/changes/archive/2026-11-28-record-erp-sync-runs/
---

# Record every synchronization round (S1-13)

## Objective

Keep one persistent record for each started synchronization round, so an administrator can see when it ran, what it saved and why it failed. This meets PRD US-002 ("the failure is recorded") and §4.2.

## Change made

- **Migration:** the additive `20261128000000_add_sync_runs` creates the `SyncRunKind` and `SyncRunResult` enums and the `sync_runs` table, with a `(started_at DESC, id DESC)` index and a non-negative check on the counts.
- **Repository:**
  - `openRun` closes leftover `running` sync records as `abandoned` and opens the new one, under the lease;
  - each page save adds its record count to the run in the same transaction;
  - `recordOutcome` closes the run in the transaction that writes `erp_sync_status`;
  - `listRuns` reads one page and the total.
- **Service:**
  - the round opens its record after the lease and the locked cooldown check, before any ERP request;
  - it counts rate-limit waits and outage retries, including the ERP client's own single retry, through the new optional `onRetry` callback on the client's list query;
  - it passes the run to page saves and outcomes.
- **HTTP:** `GET /api/v1/erp-sync/runs` is ADMIN only. It has Zod query and response schemas and an OpenAPI registration, and `openapi.json` was regenerated.

## Resulting behavior

- A started round has a `running` record before its first ERP request, and the record ends `completed`, `interrupted` or `failed`.
- Counts per resource reflect only the pages actually saved.
- A 429 that the round waits out leaves `completed` with `rateLimitWaits > 0`, which is the card's "completed with a wait" example. A 429 longer than the round, or an outage that persists, leaves `failed` with `rate_limited`/429 or `unavailable`/503, and the cooldown still applies. A 500 leaves `unexpected`/500.
- Cooldown, already-running and not-configured triggers leave no record.
- A round that cannot open its record makes no ERP request and fails.
- A leftover `running` record is closed by the next round as `interrupted`/`abandoned`.
- `/runs` answers ADMIN with paged records, newest first. It answers 400 for invalid paging, 403 for other roles, and 401 without a session or with the scheduler secret alone.

## Impact

- **Database:** one additive migration, and the previous release ignores the new table.
- **API:** a new route. `/status` and `/run` are unchanged.
- **Shared ERP client:** an optional callback, with no change to when or how it retries.
- **Risk:** a database outage at the start of a round now fails the round before any ERP request (D6, ADR-0006).
- **Web and mobile:** none.

## Validations executed

All validations ran on 2026-11-28 with Node 22.23.2 and Docker Desktop, after commit `e2cbfe0`:

- `pnpm format:check`: "All matched files use Prettier code style!".
- `pnpm verify` (exit 0):
  - typecheck and lint;
  - `Test Files  19 passed (19)`, `Tests  257 passed (257)`;
  - architecture `Tests  3 passed (3)`;
  - `spec:validate` "Totals: 6 passed, 0 failed (6 items)", including `change/record-erp-sync-runs`;
  - `openapi:check`;
  - `skills:check`.
- `pnpm test:coverage` (exit 0): `Tests  257 passed (257)`, All files 95.21 % statements, `modules/erp-sync` 92.66 %.
- `pnpm build` (exit 0).
- `pnpm test:integration` (exit 0): `Test Files  7 passed (7)`, `Tests  111 passed (111)`.
- `pnpm test:container`: the first run failed with exit 13 after "All migrations have been successfully applied.", because the readiness `fetch` in `scripts/test-container.mjs` never settled. An immediate rerun printed "Production container smoke test passed.". The failure was outside the migration, and it is reported here rather than hidden.
- Drift: after `prisma migrate deploy` on a disposable PostgreSQL 17, `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma` reported "No difference detected."
- `openspec validate record-erp-sync-runs --strict`: "Change 'record-erp-sync-runs' is valid".

The Red, Green and Refactor evidence per slice is in `openspec/changes/archive/2026-11-28-record-erp-sync-runs/tdd-evidence.md`.

## Related artifacts

- Main specification after archive: [`openspec/specs/erp-sync/spec.md`](../../openspec/specs/erp-sync/spec.md)
- [Proposal](../../openspec/changes/archive/2026-11-28-record-erp-sync-runs/proposal.md), [spec](../../openspec/changes/archive/2026-11-28-record-erp-sync-runs/specs/erp-sync/spec.md), [design](../../openspec/changes/archive/2026-11-28-record-erp-sync-runs/design.md), [tasks](../../openspec/changes/archive/2026-11-28-record-erp-sync-runs/tasks.md)
- [ADR-0006](../adr/0006-synchronization-run-records.md), [ADR-0003](../adr/0003-erp-integration-boundaries.md)
- [Operations guide](../erp-sync-operations.md#run-history)

## Usage

```bash
curl -H "Authorization: Bearer <admin session token>" \
  "https://<api origin>/api/v1/erp-sync/runs?page=1&pageSize=20"
```

## Implementation notes

- **Archive:** archived on 2026-11-28 with Kaio's confirmation, right after the `erp-sync` change (S1-05). That order keeps `openspec/specs/erp-sync/spec.md` with the S1-05 purpose and all 9 requirements: 7 from S1-05 and 2 from S1-13.
- **History load:** the S2 load must open and close its own `history_load` records. Sync rounds never close them.
- **Retry counts at the deadline:** the service counts its own wait just before waiting. If the round deadline passes during that wait, the round fails without repeating the request, and the wait still counts in `outageRetries` or `rateLimitWaits`. This only affects `failed` records. It is recorded rather than changed (gate 2 suggestion).
- **Retention:** records are never deleted. Revisit retention if the table grows past operational needs.
- **Saved items, not read items:** PRD §7.1 describes the record with items read, errors and pending items. A sync record counts the items of the pages actually saved, not the items read from the ERP, and has no pending items yet. Pending items arrive with the S2 history load by additive migration (ADR-0006).
