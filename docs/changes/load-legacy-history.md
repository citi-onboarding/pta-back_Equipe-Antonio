---
change_id: load-legacy-history
date: 2026-12-02
status: in-progress
owners: [Kaio]
tags: [history, migration, erp]
related_adrs: [ADR-0018]
openspec_change: openspec/changes/load-legacy-history/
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

## Related artifacts

- [Proposal](../../openspec/changes/load-legacy-history/proposal.md), [specification](../../openspec/changes/load-legacy-history/specs/legacy-history-load/spec.md), [design](../../openspec/changes/load-legacy-history/design.md), [tasks](../../openspec/changes/load-legacy-history/tasks.md)
- [ADR-0018](../adr/0018-legacy-history-generation-and-transaction.md)
- [Production guide](../operations/history-load-production.md)
- Task evidence: `tasks/S2-10/` in the shared workspace outside this repository.

## Usage

Run `python -I analysis/clean-history.py --customers <private XLSX> --orders <private XLSX> --receivables <private CSV> --fetch-erp` with all paths inside `analysis/data/`. Review generation counts and pending reasons, then run `pnpm history:load --dry-run`. Antonio uses the production guide's verified-backup guard for `Invoke-ProductionDatabaseStep history-load '--confirm-production'` only after release and review.

## Implementation notes

The five inferred S1-10 seller groups await approval. The optional private mapping is validated against seller identities present in the ERP snapshot. The source files are absent from this isolated worktree, so real aggregate counts are pending. The change stays in progress until review, release and Antonio's production decision are complete.
