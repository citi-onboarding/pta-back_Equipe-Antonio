---
change_id: load-legacy-history
date: 2026-12-02
status: done
owners: [Kaio]
tags: [history, migration, erp]
related_adrs: [ADR-0018]
openspec_change: openspec/changes/archive/2026-12-03-load-legacy-history/
---

# Load the legacy order and receivable history

## Objective

Prepare the three DistriLux legacy files against ERP-confirmed identities and import safe historical orders, items and pre-October 2026 titles with traceable decisions and a repeatable production procedure.

## Change made

- Added `analysis/clean-history.py` and synthetic tests. It reuses the S1 diagnostic readers/parsers, reconciles customer CNPJ and source product codes against an ERP snapshot, leaves unconfirmed seller/title identities pending, and publishes complete hashed CSV generations under ignored `analysis/data/history/`.
- Added five historical tables through one `CREATE TABLE`-only migration, Prisma models, a strict TypeScript preflight and a guarded, exclusive transactional writer. Issues and linked run counts carry the preparation generation digest. Existing ERP tables and `sync_runs` columns remain unchanged.
- Added a dry-run and production-confirmed CLI, a synthetic rehearsal fixture, CI analysis invocation, [ADR-0018](../adr/0018-legacy-history-generation-and-transaction.md) and the [production guide](../operations/history-load-production.md).

### Review corrections (Antonio, 2026-12-03)

- The writer refuses, as `conflict`, a generation that no longer carries an order, item or title already loaded, or whose newly accepted line collides with a loaded one. After the inserts and inside the locked transaction, the stored counts must equal the generation; nothing is deleted (decisions D38 and D54).
- A transaction that passes its deadline (Prisma `P2028`) is recorded as `timeout`, and the command prints only the `P####` code.
- The ADR is now [ADR-0018](../adr/0018-legacy-history-generation-and-transaction.md) (D43). The production guide gained the conflict and timeout outcomes, the rule to reuse the same three files and the first snapshot, and the reviewed "Undo one load" SQL (D53).

## Resulting behavior

- One accepted order item or pre-cutoff title is represented once; duplicate occurrences, conflicting titles and unresolved identities have fixed, source-line decisions. Canceled orders remain stored with `cancelled = true` for downstream sales exclusion.
- All prepared files, original source digests and the ERP snapshot are checked before a write. A changed input or invalid count stops the import before a run is opened. A dry run prints aggregate counts and writes nothing.
- A write records a `history_load` attempt, rejects another concurrent writer, commits history/issues/counts/completion together or rolls them back, and refuses changed payload behind a stored natural identity. A later generation can supersede a pending decision without erasing the earlier audit.

## Impact

S2-11/S2-12 can consume the new tables and generation-scoped decision contract after their owners review the field names. No HTTP route or OpenAPI response changes. Real client originals and normalized outputs remain in ignored private storage. Business-unconfirmed seller groups, source-volume discrepancy, conflicting titles and reversals keep the final production load pending Antonio's review.

## Validations executed

- `python.exe -I analysis/test-clean-history.py`: 22 synthetic tests passed after the Portão 2 fixes.
- `pnpm exec vitest run src/app/load-history-command.test.ts`: 12 tests passed after the Portão 2 fixes.
- `pnpm format:check`, `pnpm build` and `pnpm verify` passed. The latter ran typecheck, lint, 466 unit tests, 3 architecture tests, 9 strict OpenSpec items, OpenAPI and skills checks. Two existing password-heavy tests were given the same explicit 30 s timeout as neighboring auth tests after reproducible 5 s timeouts on this host.
- `pnpm test:coverage`: 31 files and 466 tests passed; 97.37% total line coverage. An earlier run with the original 5 s timeout failed in those auth tests; a temporary 20 s CLI override also passed before the test timeout correction.
- Python-generated synthetic generation with an accented filename and a corrected customer name passed `pnpm history:load --dry-run --private-root ...`, showing one accepted row per source and separate `corrected`/`loaded` customer decisions.
- The installed Docker Desktop was started and accessed outside the sandbox. The first `pnpm test:integration` run reached 273/274 tests; the single new concurrency fixture failed because Prisma cannot deserialize the `void` result of `pg_advisory_xact_lock`. After casting that test query to text, the focused historical integration file passed all six tests. A second full run reported two failures in existing ERP command tests under concurrent host load; that file passed alone (7/7). The final isolated `pnpm test:integration` run passed **13 files and 274 tests**.
- `pnpm test:container` passed. It built the runtime image, applied all 15 migrations including S2-10 and printed `Production container smoke test passed.`
- A disposable PostgreSQL with only the 15 migrations and empty ERP tables passed an actual CLI rehearsal. Dry run left all history/run tables at zero; two identical writes returned `History load completed.` Aggregate SQL: ERP customers/products/titles `0|0|0`; history orders/items/titles `1|1|1`; issues `4`; linked count rows `6`; completed history runs `2`; titles after cutoff `0`. The container was stopped.
- `analysis/test-history-backup-guard.ps1` exercised the documented PowerShell guard with simulated dump and archive-verification failures. Both stopped before the CLI and the script printed `History backup guard refusal tests passed.`
- After integrating `develop` at `648237f`, all 18 migrations applied to disposable PostgreSQL 17. A synthetic production-mode dry run left all observed tables empty. A real `pg_dump` connection failure stopped the guard before the CLI. For each of two later writes, `pg_dump` connected over TLS, the guard verified the custom-format archive with `pg_restore --list`, and the production-mode CLI completed. ERP customer, product and receivable counts stayed at zero. The order, item and pre-cutoff title counts stayed at one each, the issue count at four, the linked count rows went from three to six, and runs went from one to two. No post-cutoff title was written. The production operator still needs a fresh verified backup of the approved target.

### Real-volume rehearsal (Antonio, 2026-12-03)

Disposable PostgreSQL 17 in memory (`--tmpfs`, local port only), the real files, and one ERP snapshot copy dated 2026-12-03 that every later generation reuses. Only aggregate numbers are recorded.

| Source                               | Read   | Loaded                | Discarded                                    | Pending                                                                     | Corrected                           |
| ------------------------------------ | ------ | --------------------- | -------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------- |
| Customers                            | 129    | 120                   | 6 (duplicates)                               | 3                                                                           | 0                                   |
| Order items, no seller map           | 15,359 | 0                     | 0                                            | 15,359 (15,311 `seller_unmatched`, 48 `customer_unmatched`)                 |                                     |
| Order items, S1-10 seller groups map | 15,359 | 15,281 (4,813 orders) | 30 (duplicates)                              | 48 (`customer_unmatched`)                                                   | 2,871 (884 `numeric_price_residue`) |
| Titles                               | 8,313  | 7,915                 | 333 (296 `erp_cutoff`, 37 `duplicate_title`) | 65 (35 `invalid_receivable`, 18 `title_conflict`, 12 `reversal_unresolved`) | 3,606                               |

- Every source closes `read = loaded + discarded + pending`. The order counts above come from generation `3f113389…`, prepared with the cleaner that keeps Excel numeric price residues as exact cents (commit `03aa878`) and checked by `pnpm history:load --dry-run`: 884 lines that were `invalid_order_item` now load as `corrected`, and the 30 duplicated items of the S1-10 diagnostic are exactly the 30 discarded duplicates. The production dry run must show these counts.
- The database rehearsal below ran on the earlier generation `ba9caaf1…`, prepared before `03aa878` (order items 14,397 loaded, 4,781 orders, 28 duplicates, 934 pending with 886 `invalid_order_item`; customers and titles as above). The writer path is the same; the new generation adds about 3% more rows.
- Migrations, dry run (zero writes), first and second load `completed`; the second load changed nothing (orders 4,781, items 14,397, titles 7,915, issues 30,353, linked count rows 3). No title issued on or after 2026-10-01 was written.
- Transaction time (`sync_runs.ended_at - started_at`): 7.9 s, 8.7 s, 8.7 s and 9.7 s across four local loads; 222 queries per load.
- "Undo one load" on the real volume: before `4781|14397|7915|30353|3|1`, after all zero, `COMMIT`; the run became `failed`/`undone`; a new load of the same generation ended `completed`; the SQL with a wrong digest stopped with `Undo refused` and changed nothing.
- Projected production time: about 60 s for generation `3f113389…` (about 57 s for the rehearsed one), under the 150 s check (half of the 300 s transaction deadline). Round trip from the operator's machine to the production session pooler, measured as TCP connect time on 2026-12-03: 170 to 204 ms after a first 293 ms (mean 179 ms). Projection = slowest local transaction (9.7 s, scaled by 3% to 10.0 s for the extra rows) + about 233 queries (222 rehearsed, plus 11 for the extra batches) x mean round trip + 20% (215 ms); with the slowest sample + 20% (352 ms), about 92 s. The round trip stays under the limit up to about 600 ms. The production `postgres` role has no `statement_timeout` or `idle_in_transaction_session_timeout` of its own; only the transaction's 300 s deadline applies. The upload of the rows and a slower production server are not in the projection; the margin covers them, and `timeout` (P2028) reports it if not.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-03-load-legacy-history/proposal.md), [specification](../../openspec/changes/archive/2026-12-03-load-legacy-history/specs/legacy-history-load/spec.md), [design](../../openspec/changes/archive/2026-12-03-load-legacy-history/design.md), [tasks](../../openspec/changes/archive/2026-12-03-load-legacy-history/tasks.md)
- [ADR-0018](../adr/0018-legacy-history-generation-and-transaction.md)
- [Production guide](../operations/history-load-production.md)
- Task evidence: `tasks/S2-10/` in the shared workspace outside this repository.

## Usage

Run `python -I analysis/clean-history.py --customers <private XLSX> --orders <private XLSX> --receivables <private CSV> --fetch-erp` with all paths inside `analysis/data/`. Review generation counts and pending reasons, then run `pnpm history:load --dry-run`. Every later generation reuses the same three files and the first load's snapshot copy (`--snapshot analysis/data/history/erp-snapshot-<date>.json` instead of `--fetch-erp`), as the production guide's section 3 requires. Antonio uses the production guide's verified-backup guard for `Invoke-ProductionDatabaseStep history-load '--confirm-production'` only after release and review.

## Implementation notes

Without a seller map no order item loads: none of the 11 seller spellings in the orders file matches one of the 5 sellers in the ERP snapshot. Antonio approved the map built from the five S1-10 seller groups (11 spellings to 5 ERP sellers; decision D55, 2026-12-03) and tells the business owner; if she disagrees later, the load is undone through "Undo one load" and loaded again. The map is private, lives only under `analysis/data/` and never enters the repository. Conflicting titles, reversals and the source-volume discrepancy stay pending for the business owner.
