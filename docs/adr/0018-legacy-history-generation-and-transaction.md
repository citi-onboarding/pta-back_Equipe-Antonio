---
title: ADR-0018
status: accepted
date: 2026-12-02
owners: [Kaio]
tags: [history, migration, audit, reliability]
supersedes: null
superseded_by: null
---

# 0018: Version historical decisions by generation and commit each load atomically

## Context

S2-10 turns three legacy files into historical order items and pre-October 2026 titles. The source can contain duplicate lines, unconfirmed sellers, conflicting titles and later business approvals. A source line can therefore be pending in one preparation and accepted in a later one. The database also needs a repeatable write: a crash after inserting orders must not leave partial items, issues or counts, and a second run with identical input must not change accepted history.

The task requires a migration that creates tables only, while `sync_runs` already has a `history_load` kind but no S2-specific counters. A fresh rehearsal database may have no ERP customer or product copies.

## Decision

- A prepared generation is identified by the digest of its exact source-file, ERP-snapshot, optional approved-seller-map and normalized-CSV digests. The current pointer is published only after every output is staged. The importer verifies the complete generation before a write.
- Historical orders use the source order number as their natural key; titles use the title number. Items use source file and line as a stable provenance key and a separate normalized business identity digest to prevent a duplicate item from being inserted under another source line. An existing natural key with a changed payload causes the entire attempted write to fail. Historical ERP codes are stored as values and have no foreign key to the current ERP tables.
- Each persisted issue key includes the generation digest, source file, line, action and reason. Linked `history_load_counts` rows carry the same digest. An identical rerun adds no issue identities. When an approved later generation changes a source-line decision, both decisions remain attributable to their generations; readers use the latest completed run's digest to select current decisions.
- A write creates a `running` `sync_runs` record, then enters one database transaction, obtains a transaction-scoped advisory lock, compares existing payloads, inserts accepted history/issues/counts and closes the run as completed. On rollback, a separate update marks the attempt failed with a fixed code. A subsequent exclusive attempt marks stranded running history runs interrupted. ERP-sync runs are untouched.
- The load only adds history. Inside the locked transaction, after the inserts, the stored order, item and title counts must equal the generation's; otherwise the attempt fails with the fixed `conflict` code and rolls back. A generation that drops an accepted row is therefore refused, and nothing already stored is deleted (Antonio's decision D38, 2026-12-03). Removing loaded history needs a separately reviewed procedure: the guide's "Undo one load" SQL, run only by Antonio after a verified backup (D53).
- A transaction that exceeds its deadline (Prisma `P2028`) closes the run with the fixed `timeout` code; the command prints only the `P####` code, never the error message.
- The migration consists only of new `CREATE TABLE` statements, including a count table linked to `sync_runs.id`; it does not alter `sync_runs` or applied ERP tables. Production writes also require the existing guarded target/TLS and verified-backup procedure.

## Consequences

### Positive

- A repeated generation cannot silently rewrite accepted business facts or duplicate issue rows.
- Corrections remain auditable across generations without representing two final outcomes in a single generation.
- History is usable in a migrated rehearsal database before any ERP synchronization, while the private preparation still verifies accepted codes against the ERP snapshot.
- An error after any staged insert rolls back history, issues, counts and completed status together.

### Negative

- History consumers must join the latest completed `history_load` run to `history_load_counts` and filter `history_load_issues` by its generation digest. Counting all issue rows across generations would mix old and current decisions.
- A source-line move behind an existing normalized item identity is rejected for reconciliation rather than silently relinked.
- A generation that removes an accepted row is refused as `conflict`; correcting loaded history requires the reviewed undo procedure and a new load (D38, D53).
- Duplicate lines keep the first spreadsheet occurrence. When a later approved seller map makes an earlier pending line identical to a later loaded line, the earlier line becomes the kept one and the loaded line becomes a discarded duplicate: that generation is refused as `conflict` (D54). Preferring the line whose seller matched without the map is left for a later generation rule.
- Every attempted write creates a run record even when the history transaction fails. A process crash can leave `running` until a later exclusive attempt marks it interrupted.
- The one large transaction needs a bounded timeout and must be measured on a disposable database with realistic volume before the production run.

## Alternatives considered

### Keep issues keyed only by source file and line

It cannot distinguish a later approved decision from an earlier pending decision. Deleting or overwriting the old row would lose the audit trail.

### Add S2 counters to `sync_runs`

ADR-0006 anticipated this. Kaio selected a `CREATE TABLE`-only migration for S2-10 on 2026-12-02; the linked count table preserves the run relationship without changing the existing table.

### Commit the run only with historical rows

A rollback would erase the failed attempt. The separate initial run preserves fixed-code failure evidence, while the history transaction prevents a false completed result.

### Use a local process lock

Operators on different machines would not coordinate. PostgreSQL's transaction-scoped advisory lock applies at the shared database and releases on commit or rollback.

## References

- [OpenSpec change](../../openspec/changes/archive/2026-12-03-load-legacy-history/proposal.md)
- [ADR-0006: Synchronization run records](0006-synchronization-run-records.md)
- [History load operations](../operations/history-load-production.md)
