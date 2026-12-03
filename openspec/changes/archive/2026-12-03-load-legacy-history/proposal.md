## Why

DistriLux cannot inspect sales history since 2025 in the portal because the legacy orders and receivables remain in three inconsistent spreadsheets. S2-10 must produce a repeatable, auditable import before the history report and churn work can consume those records, while keeping uncertain records out of production.

## What Changes

- Clean the customer cross-reference, order workbook and receivables CSV into one typed, source-traceable historical dataset. Accept only ERP-confirmed identifiers; place unresolved customer, seller, product and receivable cases in reasoned quarantine. Preserve cancellation and the 2026-10-01 ERP title boundary.
- Add historical order, item, receivable, issue and load-count storage through a migration that only creates tables. Keep one `history_load` entry in the existing `sync_runs` table for each write attempt and associate its counts without changing that table.
- Add a guarded local import command with whole-input validation, dry run, atomic historical writes and repeatable results. It has no HTTP route. Only an operator with database credentials can invoke it.
- Document and rehearse the production sequence: verified backup, released migrations, private cleaning, dry run, load, count reconciliation and recovery on a fresh migrated database.

## Capabilities

### New Capabilities

- `legacy-history-load`: Safe, deterministic preparation and import of pre-October 2026 historical orders and titles, including quarantine, run audit and production guards.

### Modified Capabilities

None. The existing ERP synchronization and sales dashboard contracts do not change in this task. Later consumers will have separate changes.

## Impact

- **Business:** Historical records become available in the database for S2-11, S2-12 and future period reporting. The production import remains conditional on review of quarantined rows, the seller mapping and source-volume discrepancy.
- **Database:** New `history_*` tables only; no alteration of applied migrations, ERP tables or `sync_runs`. Historical ERP codes do not have foreign keys to current ERP copies, allowing rehearsal with empty ERP tables.
- **Security and privacy:** Originals and generated files remain in Git-ignored `analysis/data/`; only synthetic fixtures enter Git. Neither logs nor issue rows carry credentials, contacts or raw personal data. Production writes use the existing guarded backup/TLS procedure and explicit confirmation.
- **Observability:** One fixed-code `history_load` run per write attempt, linked aggregate counts and line-level reason codes for corrections, discards and pending rows.
- **API and dependencies:** No new route or OpenAPI change. Python analysis and a TypeScript CLI reuse existing parsers, ERP access and database facilities. Add the new Python tests to CI and run PostgreSQL integration tests for persistence.
- **Documentation:** New production runbook, change summary and an ADR if the history identity/transaction contract warrants one. US-012 report UI/API, monthly revenue, churn, S2-01 setup/sync and deployment scheduling remain out of scope.
