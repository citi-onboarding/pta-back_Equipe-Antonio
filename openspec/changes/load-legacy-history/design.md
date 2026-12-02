## Context

See `proposal.md` and `specs/legacy-history-load/spec.md`. S1-10/11/12 supplied diagnostic parsers, but no import. `SyncRun.kind` already includes `history_load`; its columns are ERP-oriented. `docs/operations/production-database.md` contains the production target, TLS, backup and confirmation procedure. The order workbook has formulas without cached totals, and the three source files contain client data that must remain outside Git.

## Goals / Non-Goals

**Goals:**

- Make the clean output deterministic for the same three files and ERP snapshot, with a source-line decision for each read row.
- Make the writer validate every input before mutation, then commit all historical rows, issues and aggregate counts together.
- Permit an empty-ERP-table rehearsal and a production import through the existing guarded operations flow.

**Non-Goals:**

- No HTTP endpoint, dashboard/history report, monthly revenue logic, churn model, credit-rule change or automatic resolution of business ambiguity.
- No attempt to infer a historical seller from a customer's current ERP assignment or to load ambiguous name-only customer records.
- No change to applied migrations or to existing `sync_runs` columns.

## Decisions

### 1. Reuse parsers while separating diagnosis from import

`analysis/clean-history.py` loads the S1 diagnostic modules through explicit file imports (their hyphenated names are not Python package names). It reuses their workbook/CSV readers and normalization functions and wraps them in import-specific validation and output logic. It retrieves a complete customer and product ERP snapshot using the repository's existing ERP settings and pagination conventions. The snapshot contains only the fields needed for identity and seller verification; a canonical snapshot digest and source-file digests go into a manifest. Any pagination inconsistency fails the preparation.

Alternative considered: copy the three scripts into one importer. That would allow parser behavior to drift from the reviewed diagnostics. A broad refactor of all three diagnostics into a shared package is also possible but enlarges this high-risk change. If a reused function has diagnostic-only behavior (notably `profile_quantity('1.000')`), add a narrow shared parser with tests and keep diagnostic output stable.

### 2. Accept only verifiable identities and quarantine uncertainty

Customer acceptance paths are: a unique CNPJ in the ERP snapshot, a direct ERP code that exists, the one confirmed ERP code shared by the other rows of the same order, or a unique customer-workbook name whose CNPJ was confirmed against the ERP. A normalized name without that provenance is a review candidate, never an accepted match. Product acceptance paths are an existing ERP code or a description that maps to exactly one code in the source and whose code exists in the ERP snapshot. A conflicting code/description, or an ERP code not in the snapshot, is pending. Seller spellings map only by exact ERP seller identity or a separately approved private mapping. The five inferred S1-10 clusters are not automatically approved. Rows with unresolved seller stay pending; do not store a raw seller name as a fallback. This implements Kaio's quarantine decision of 02/12/2026.

Alternatives considered: fuzzy name matching or deriving the seller from the customer's present ERP record. Both would silently invent historical identity; reject them. A manual mapping file may later resolve pending rows, but it must be approved, versioned by digest and kept under ignored `analysis/data/`.

### 3. Model source-row decisions and stable output generations

Each business row receives exactly one terminal outcome per generation: `loaded`, `discarded` or `pending`; `corrected` is a separate audit flag/reason on a loaded row. Emit strict, named CSVs for orders, items, receivables, issues and per-source counts. Every issue uses fixed action/type/reason codes plus source file, sheet/line and an allowlisted set of non-personal codes/numbers. Persisted issues and linked counts carry the immutable generation digest. No original contact field, company name, seller spelling or free-text exception goes into those CSVs or the database. For customer cross-reference rows, `loaded` means safely matched for lookup, not inserted as a new customer.

Write to a new `analysis/data/history/generations/<digest>/` directory first. Only after all files and checksums are complete, atomically replace a small `analysis/data/history/current.json` pointer to the generation. The loader reads only the pointed generation and verifies every file digest, source digest and ERP snapshot digest before writes. A failure before pointer publication leaves the previous generation current. Versioned generations make a mixed old/new output set impossible. This stays within the card's `analysis/data/history/` destination and `.gitignore` coverage.

Alternative considered: overwrite each named CSV in place. A failure after one replacement would leave a mixed generation and could invalidate dry-run versus write counts.

### 4. Preserve duplicate and cancellation semantics

The source S1-10 comparison, using resolved customer/product/seller and normalized order/date/quantity/unit/price/status, identifies exact and near duplicate occurrences. Keep the first source line of a confirmed group, log every later occurrence as discarded, and never equate missing seller with present seller. Lines whose identity cannot be resolved are pending rather than deduplicated by guess. Do not hardcode the diagnostic's 5/25 counts; compare observed aggregate counts to them in the private rehearsal. A whole order is accepted only when its customer, seller, date and status are internally consistent. Canceled orders and their accepted items remain stored with `cancelled=true`; downstream order-sales queries must filter canceled rows, while RN-17 revenue remains title-based.

Alternative considered: discard all canceled rows or coalesce any repeated product. Both lose historical meaning.

### 5. Keep the October boundary and title conflicts explicit

Only titles with emission date before 2026-10-01 enter historical receivables. Later rows receive a fixed `erp_cutoff` discard reason, even if the ERP snapshot currently lacks that title. Identical pre-cutoff copies collapse by title number; all copies with conflicting normalized content, and all reversal rows, remain pending with fixed reasons until Finance resolves them. Normalize dates, installments and money using S1-11 code; when payment date and status disagree, use a correction only if the existing diagnostic rule determines it unambiguously at the file reference date, otherwise quarantine. Do not use the old titles for credit availability in S2-10.

Alternative considered: select the first conflicting copy or net a reversal into revenue. Neither has a business-approved meaning.

### 6. Create only new tables, with natural keys and linked counts

The migration creates `history_orders`, `history_order_items`, `history_receivables`, `history_load_issues` and `history_load_counts` through `CREATE TABLE` statements with primary, unique, foreign-key and check constraints declared inside those statements. It has no standalone `ALTER TABLE` or `CREATE INDEX` statement and does not alter `sync_runs` or ERP tables. `history_orders` has a natural source-order identity and typed date, ERP customer/seller codes, status and cancellation flag. `history_order_items` has a stable source file/line identity, an accepted-order reference, ERP product code, quantity, unit price cents, total cents and a normalized comparison digest. `history_receivables` is unique by title number and stores ERP customer code, order reference, installment, amount cents, issue/due/payment dates and canonical status. Historical ERP codes are plain values, not foreign keys to current ERP tables. `history_load_issues` has a unique generation/source-file/line/action/reason identity and only safe allowlisted fields. This preserves earlier pending decisions when an approved later generation accepts the same line; readers join the latest completed run's generation digest to see current decisions. `history_load_counts` links to `sync_runs.id`, carries the same generation digest and records per-source read/loaded/discarded/pending/corrected totals, with nonnegative checks and `read = loaded + discarded + pending`.

The source order number is a natural key within the one named source workbook. A conflicting date/customer/status for that number is pending before the DB stage. On import, any existing natural key with changed payload fails the entire write; an unchanged row is a no-op. This makes same-file reruns idempotent without silently rewriting historical facts. A source-file or ERP-snapshot change starts a new generation, but still must pass the existing-key conflict check. The schema and CSV columns become a contract for S2-11/S2-12; their owners should review the proposed names before the migration is committed.

Alternative considered: add S2 counters to `sync_runs` by `ALTER TABLE`, anticipated by ADR-0006. Kaio selected `CREATE TABLE` only on 02/12/2026; linked counts preserve the shared run record without that alteration. Another alternative is unique keys based only on row positions; they would not detect source records that move or collide by business identity.

### 7. Preflight, exclusive transaction and truthful run history

`scripts/load-history.ts` delegates parsing/preflight to a testable command function; the script itself wires environment, filesystem and `createDatabase()` only. Use strict schemas for the manifest and every CSV row, expected headers/files, typed dates/cents/keys, uniqueness, foreign references among historical CSVs, source path containment and count balance. Read and validate the complete generation before opening a `history_load` run. `--dry-run` exits after this preflight with safe aggregate counts and no DB mutation.

For a write, create a `running` sync run with fixed kind. Enter one database transaction and acquire a transaction-scoped advisory lock for the history load; a concurrent loser rolls back, then its own run is marked failed with fixed `busy` code. After acquiring the lock, close prior abandoned `history_load` runs as interrupted (exclude the current ID), compare existing natural-key payloads, then write/upsert accepted rows and issues, insert linked counts and close the current run as completed within that same transaction. Allow a bounded transaction timeout sized by the fresh-DB rehearsal. On exception, rollback leaves no partial history; outside the failed transaction, mark the current run failed using a fixed code only. If the process dies before that mark, the next locked run marks it interrupted. ERP-sync runs are untouched.

Alternative considered: create the run only inside the history transaction. A rollback would erase evidence of a failed attempt, contradicting the shared-run audit. A persistent process lock outside the database would not coordinate operators on different machines.

### 8. Production preflight uses the existing guarded procedure

`NODE_ENV=production` without `--confirm-production` stops before connecting for write. On a write, display only the parsed database hostname. `docs/operations/history-load-production.md` calls the existing `Invoke-ProductionDatabaseStep` guard from `docs/operations/production-database.md`, extended for `history-load`: it checks the approved target and TLS settings, creates a custom-format `pg_dump`, validates it with `pg_restore --list`, and only then invokes the load with the exact confirmation flag. The guide distinguishes the application and migration DB URL variants, does not print connection strings, and records aggregate counts. A direct CLI call with the flag remains an operator capability; the verified-backup guarantee belongs to the guarded production procedure, not to an unverifiable assertion by the CLI.

Alternative considered: rely on the confirmation flag alone. That does not prove a backup exists. Reimplementing the production guard in a second, weaker guide risks diverging TLS and target checks.

## Risks / Trade-offs

- Unconfirmed seller groups or name-only customers → quarantine with reasons; the guide and PR state exact pending counts and require Antonio's review before production publication.
- Source/ERP listing changes during preparation → validate pagination and snapshot digest, then freeze a generation; reject changed inputs at import.
- A 15k-item transaction can exceed the database timeout → measure on a fresh migrated PostgreSQL instance, set an explicit bounded timeout, batch within one transaction, and fail without partial writes if the budget is exceeded.
- Source-line issue audit could leak names through arbitrary error text → use fixed codes and allowlisted fields, synthetic privacy tests and no raw exception logging.
- A linked count table requires a join for administrators → document the query for S2-11; this preserves the CREATE TABLE-only migration decision.
- A complete historical import cannot be claimed while material rows remain pending → report accepted and pending counts separately; leave production go/no-go to Antonio after review.

## Migration Plan

1. Land the reviewed OpenSpec and tests, then the additive CREATE TABLE-only migration, importer and guide. Generate the Prisma client from the changed schema. Do not rewrite any applied migration.
2. Run a full synthetic rehearsal on a new disposable database with migrations only and empty ERP tables; prove dry run, refused confirmation, verified backup path, first write, identical second write, changed-input refusal, concurrent attempt, failure rollback and count queries.
3. After release to `main` and S2-01 first ERP synchronization, Antonio uses the guarded Supabase procedure: verify target/TLS, dump and verify backup, deploy released migrations, clean privately, review pending counts, dry run, write with confirmation, compare SQL counts to rehearsal expectations and run again to prove unchanged history. No real source row or credential enters Git, PR or chat.
4. On a failed import, retain the verified backup and inspect fixed failure code and counts. Atomic history rollback permits correction and retry of the same generation. Database restore is an explicit Antonio-controlled operation following the existing production guide, not an automatic importer action.

## Open Questions

- Fernanda, via Antonio, still needs to confirm the five seller groups and explain the PRD/source volume difference. The approved quarantine behavior keeps this from changing the implementation approach.
- Finance needs to decide the meaning of old reversal/conflicting title rows before any of them can leave quarantine. The current behavior is fixed: exclude them with reasons.
- S2-11/S2-12 owners need to review the proposed field names before consuming the tables. Their consumers are outside this change, and any later contract change requires a new reviewed migration/spec.
