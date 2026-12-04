# Legacy history load operations

Antonio operates this procedure after the S2-10 change is released to `main`. It imports the three legacy sources through a private prepared generation. The customer workbook supplies a CNPJ-confirmed cross-reference; it does not create customers. The ERP remains the authority for customer and product codes. Historical titles issued on or after 2026-10-01 remain with the ERP and are excluded from this load.

This guide extends [Production database operations](production-database.md). Use that guide's `Assert-ProductionTarget` and `Invoke-ProductionDatabaseStep` functions from the **same released commit**. The latter now accepts `history-load`; it verifies the target and TLS settings, creates a custom-format `pg_dump`, checks the archive with `pg_restore --list`, and only then invokes `pnpm history:load --confirm-production`. Do not run the write CLI directly against production.

Never print or share the ERP key, database URL, CNPJ, source row, contact details, customer name, seller spelling, archive or raw exception. Keep all three originals, the ERP snapshot, approved seller mapping and generated CSVs inside ignored `analysis/data/` on private storage. Record only generation hashes and aggregate counts in the task/PR.

## 1. Confirm the release and target

1. Antonio confirms the released `main` SHA, this change's migration, S2-01's successful first ERP synchronization, and the S2-11/S2-12 owners' acceptance of the history table contract. Use the production guide's steps 1–4 to verify Supabase project reference, host, TLS certificate, pooler user and the separate app/migration URL variants. Keep the production variables in the private shell only.
2. Confirm that the production PostgreSQL client tools are available and that `pg_dump` is at least as new as the server. Run `Assert-ProductionTarget -Variant app` before viewing any count. The app URL is for the load; the migration URL is for `pnpm db:migrate:deploy`.
3. Antonio confirms the five seller clusters with Fernanda before approving any mapping. Until then, unresolved seller rows remain pending. Finance decides the disposition of reversal and conflicting-title rows before any of those rows can enter history. The 15,359 source order lines versus the PRD's approximate 9,700 also require a business explanation; neither number is hardcoded.

## 2. Rehearse on a disposable database

Use a new local PostgreSQL database with **only released migrations**, empty `customers`, `products` and `receivables`, and a local `DATABASE_URL`. Never use the production variables for this step. The existing `tests/integration/start-postgres.ts` and `src/app/history-writer.integration.test.ts` cover the same migration-only setup with synthetic data; `pnpm test:integration` needs a working container runtime. Run the following from the released repository root with Node 22 and the Python environment described in `analysis/README.md`:

```powershell
python -I analysis/create-synthetic-history.py
# Copy the printed directory into $SyntheticRoot; it is under analysis/data/.
$SyntheticRoot = 'analysis/data/synthetic-rehearsal-<printed id>'
$env:NODE_ENV = 'development'
$env:DATABASE_URL = '<disposable local PostgreSQL URL>'
pnpm db:migrate:deploy
pnpm history:load --dry-run --private-root $SyntheticRoot
pnpm history:load --private-root $SyntheticRoot
pnpm history:load --private-root $SyntheticRoot
```

The dry run must report one loaded cross-reference row, one order item and one pre-cutoff title, without a `sync_runs` write. The two writes must leave one historical order/item/title and two completed `history_load` runs with identical per-source counts. The canceled-order query below must contribute zero when a canceled synthetic order is used. Run the integration suite to exercise changed-payload refusal, rollback after a staged order, abandoned run recovery and the busy advisory lock. If any check fails, stop before production.

For the backup guard rehearsal, use a disposable target configured with the production guide's TLS and target constraints. Force `pg_dump` to fail once and verify that `Invoke-ProductionDatabaseStep history-load '--confirm-production'` refuses to start the CLI. Repeat with a valid custom archive and confirm `pg_restore --list` succeeds before the CLI starts. Do not substitute a successful dump message for archive verification.

## 3. Prepare the private generation

Place the three unmodified source files under `analysis/data/`. The shell variables below hold **file paths**, not source values. Use the names of the private copies; do not rename fields inside them. `--fetch-erp` downloads a complete customer/product reference into the ignored snapshot file and requires `ERP_API_URL` and `ERP_API_KEY` in the private environment or `.env`.

```powershell
$CustomersFile = 'analysis/data/<customer workbook>.xlsx'
$OrdersFile = 'analysis/data/<order workbook>.xlsx'
$TitlesFile = 'analysis/data/<receivables file>.csv'
python -I analysis/clean-history.py --customers $CustomersFile --orders $OrdersFile --receivables $TitlesFile --fetch-erp
```

If the snapshot download fails with "check private inputs", the ERP may be rate-limiting the key (HTTP 429; the download does not honor `Retry-After`). Wait a few minutes and run the same command again.

**Every later generation uses the same three files (same names and contents) and a copy of the first load's snapshot.** A seller code only counts if it is in the snapshot in use, the source file name is part of each title's key and payload digest, `VENCIDO` depends on the export date, and `--fetch-erp` overwrites `analysis/data/history/erp-snapshot.json`, which makes the earlier generation fail its hash check. Right after the first load's preparation, copy the snapshot to `analysis/data/history/erp-snapshot-<date>.json` and prepare later generations with `--snapshot analysis/data/history/erp-snapshot-<date>.json` instead of `--fetch-erp`. Before any new `--fetch-erp`, copy the current snapshot under another name; a new download needs Antonio's review.

Only after Fernanda and Antonio approve a seller map may the operator provide `--seller-mapping analysis/data/<approved map>.json`. Its keys are legacy spellings and its values are exact seller codes already present in the ERP snapshot. The map remains private and its digest enters the generation manifest. A missing or unapproved spelling stays pending. The command writes all normalized CSVs and the safe issue ledger into a new immutable `analysis/data/history/generations/<digest>/` directory, then publishes `current.json` last. A preparation failure preserves the previous current generation.

Review aggregate counts only:

```powershell
$Generation = (Get-Content analysis/data/history/current.json -Raw | ConvertFrom-Json).generation
$Counts = Import-Csv "analysis/data/history/generations/$Generation/counts.csv"
$Counts | Select-Object source_file, read, loaded, discarded, pending, corrected
Import-Csv "analysis/data/history/generations/$Generation/issues.csv" |
  Where-Object action -ne 'loaded' |
  Group-Object source_file, action, reason |
  Select-Object Name, Count
```

Check `read = loaded + discarded + pending` in each source, and `corrected <= loaded`. Compare the observed exact/near duplicate and cutoff totals with the S1-10/S1-11 diagnostics, investigating differences without forcing the old diagnostic counts. Antonio decides whether the **remaining pending** rows allow a partial publication; never describe a partial load as complete. The generated CSVs contain codes and line numbers but stay private because they derive from client data.

## 4. Dry run and guarded write

Use the production app URL only through the verified shell configuration in the production database guide. A dry run checks pointer, source/snapshot/mapping and CSV hashes, exact headers, types, dates, cents, unique identities, references and count balance before any database write. It does not need the database connection. Compare its aggregate output with the preparation summary.

```powershell
$env:NODE_ENV = 'production'
pnpm history:load --dry-run
```

If the output differs or any pending category lacks a recorded owner, stop. Once Antonio approves the observed generation and counts, invoke the existing guard. It creates and verifies a fresh backup **for this write**. The CLI also requires the exact confirmation flag and displays only the database hostname.

```powershell
Invoke-ProductionDatabaseStep history-load '--confirm-production'
```

The guard stops before the load if the target, TLS or backup check fails. The writer preflights before opening its `history_load` run, then holds a transaction-scoped advisory lock. History rows, safe issues, linked counts and the completed run commit together. A rolled-back attempt is marked failed with a fixed code; a later exclusive attempt marks an abandoned running history run interrupted. ERP-sync runs are not changed.

## 5. Verify and repeat

Run the following through the production guide's verified `psql` connection, without selecting individual records:

```sql
SELECT kind, result, failure_kind, count(*)
FROM sync_runs WHERE kind = 'history_load'
GROUP BY kind, result, failure_kind ORDER BY result;

SELECT source_file, generation_digest, read, loaded, discarded, pending, corrected
FROM history_load_counts
WHERE run_id = (SELECT max(id) FROM sync_runs WHERE kind = 'history_load' AND result = 'completed')
ORDER BY source_file;

SELECT
  (SELECT count(*) FROM history_orders) AS orders,
  (SELECT count(*) FROM history_order_items) AS items,
  (SELECT count(*) FROM history_receivables) AS titles,
  (SELECT count(*) FROM history_load_issues
    WHERE generation_digest = (
      SELECT generation_digest FROM history_load_counts
      WHERE run_id = (SELECT max(id) FROM sync_runs WHERE kind = 'history_load' AND result = 'completed')
      LIMIT 1
    )) AS current_generation_decisions;

SELECT COALESCE(SUM(i.total_cents), 0) AS active_order_sales_cents
FROM history_order_items i JOIN history_orders o ON o.order_number = i.order_number
WHERE o.cancelled = false;

SELECT count(*) AS invalid_legacy_cutoff
FROM history_receivables WHERE issued_on >= DATE '2026-10-01';
```

The `items` and `titles` counts must match the corresponding loaded counts of the reviewed generation. `invalid_legacy_cutoff` must be zero. The active-order query is the required exclusion of canceled orders; RN-17 revenue is title-based and is not calculated from that order sum. Issues from earlier generations remain audit history; use the latest completed run's `generation_digest` to view current decisions. Re-run `Invoke-ProductionDatabaseStep history-load '--confirm-production'` only after another verified backup and confirm that all historical row/issue counts remain unchanged while a second completed run and three linked count rows appear.

## 6. Failure and recovery

- `Invalid prepared generation.`: no load run or history write started. Recheck only the private files and regenerate; never edit the manifest or CSVs by hand.
- `Production confirmation required.` or a target/backup guard error: no history write started. Fix the prerequisite, then rerun the guard.
- `History load busy.`: another writer holds the lock. Do not run concurrently; wait for its outcome and reconcile counts.
- `History load failed.` with fixed `conflict` or `write_failed`: inspect the safe run code and aggregate counts. The transaction rolled back. Resolve the private input or database fault, prepare a new generation if needed, and retry through a fresh verified backup.
- `conflict` also happens when the new generation does not carry a row that is already loaded, or when a new seller map joins a pending line with a loaded one (a repeated line, or an order whose lines now disagree). Nothing was written and nothing was deleted. **Stop and talk to Antonio**; do not edit the files to force it. Removing loaded history is only done through "Undo one load" below.
- `History load failed.` after `Database error code: P2028`, with run code `timeout`: the transaction passed its 300 s deadline, or could not start within its 10 s wait for a connection, and rolled back. Do not retry with the same setup; Antonio measures again (round trip and rehearsal time) before any change to the batch size or deadline.
- A crashed `running` history run becomes `interrupted` on the next successful exclusive attempt. If no later attempt is authorized, leave it visible for Antonio to investigate.

Do not restore production automatically for a rolled-back history write. If a migration or a separate database operation damaged the target, Antonio decides whether to restore the verified dump through the production guide's `restore` step and its separate confirmation. Record the release SHA, generation hash, backup verification, aggregate dry-run/SQL counts, run IDs and unresolved pending categories without exposing client records.

### Undo one load

Use only when Antonio decides that loaded history must come out (for example, a title loaded in good faith turns out to be a reversal). The writer only adds rows and refuses a generation that drops one, so the tables always hold exactly the latest completed generation; undoing it removes the loaded history as a whole. To return to an earlier generation, load that generation again afterwards. The issue and count rows of earlier generations stay as audit; every completed `history_load` run is marked `failed` with run code `undone`, so readers that use the latest completed run see no current load.

Preconditions, all required: a fresh `pg_dump` verified with `pg_restore --list` (the production guide's backup step), the generation digest of the latest completed run (query in section 5), no load running, and Antonio running it himself through the verified `psql` connection. Replace `<generation digest>` with that digest. Review the "before" counts, then the "after" counts, and only then type `COMMIT;` (`ROLLBACK;` otherwise).

```sql
\set ON_ERROR_STOP on
BEGIN;
SELECT pg_advisory_xact_lock(210, 10);

SELECT
  (SELECT count(*) FROM history_orders) AS orders,
  (SELECT count(*) FROM history_order_items) AS items,
  (SELECT count(*) FROM history_receivables) AS titles,
  (SELECT count(*) FROM history_load_issues WHERE generation_digest = '<generation digest>') AS generation_issues,
  (SELECT count(*) FROM history_load_counts WHERE generation_digest = '<generation digest>') AS generation_count_rows,
  (SELECT count(*) FROM sync_runs WHERE kind = 'history_load' AND result = 'completed') AS completed_runs;

DO $$
DECLARE
  expected CONSTANT text := '<generation digest>';
  latest text;
BEGIN
  SELECT c.generation_digest INTO latest
  FROM history_load_counts c
  WHERE c.run_id = (
    SELECT max(id) FROM sync_runs WHERE kind = 'history_load' AND result = 'completed'
  )
  LIMIT 1;
  IF latest IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'Undo refused: the latest completed history load is another generation';
  END IF;
  DELETE FROM history_order_items;
  DELETE FROM history_orders;
  DELETE FROM history_receivables;
  DELETE FROM history_load_issues WHERE generation_digest = expected;
  DELETE FROM history_load_counts WHERE generation_digest = expected;
  UPDATE sync_runs SET result = 'failed', failure_kind = 'undone'
  WHERE kind = 'history_load' AND result = 'completed';
END $$;

SELECT
  (SELECT count(*) FROM history_orders) AS orders,
  (SELECT count(*) FROM history_order_items) AS items,
  (SELECT count(*) FROM history_receivables) AS titles,
  (SELECT count(*) FROM history_load_issues WHERE generation_digest = '<generation digest>') AS generation_issues,
  (SELECT count(*) FROM history_load_counts WHERE generation_digest = '<generation digest>') AS generation_count_rows,
  (SELECT count(*) FROM sync_runs WHERE kind = 'history_load' AND result = 'completed') AS completed_runs;
-- Every "after" value must be 0. Then:
-- COMMIT;   (or ROLLBACK; if any value is not 0)
```

After the `COMMIT`, a new load of the same or another reviewed generation goes through the normal guarded step and must end `completed`.
