---
title: ADR-0006
status: accepted
date: 2026-11-28
owners: [Kaio Ruan da Silva Barros]
tags: [erp-sync, history-load, observability, security]
supersedes: null
superseded_by: null
---

# 0006: Synchronization run records: one shared table, fixed codes only

## Context

PRD US-002 requires that a synchronization failure is recorded, and PRD §4.2 lets the administrator see the synchronization log. Until S1-13, `erp_sync_status` kept only the latest result. PRD §7.1 describes one entity, "Registro de sincronização e carga", which covers both the hourly ERP synchronization and the S2 legacy data load. That makes the table a contract between two features. A record also has to explain failures without exposing the ERP key or ERP responses.

## Decision

- **One table for both kinds.** Every started run keeps one row in `sync_runs`. The `kind` column takes `erp_sync` or `history_load`, and both enum values exist from the first migration. Columns that only the S2 load needs (pending items) arrive by additive migration.
- **Fixed codes only.** A record never stores free text. Failures are a fixed `failure_kind` code plus the ERP HTTP status. Exception messages, ERP bodies, headers, keys, tokens and synchronized data are never written.
- **Writes inside the existing transactions.** The record opens inside the lease, and each page's count is written in that page's transaction. The close is written with `erp_sync_status`, so the record and the status cannot disagree.
- **Abandoned records belong to the next run.** A record left `running` by a crash is closed by the next run of the same kind as `interrupted`/`abandoned`. A sync round never closes a `history_load` record.
- **A run never proceeds without its record.** If the record cannot be opened, the round makes no ERP request and fails.

## Consequences

### Positive

- An administrator can answer "why did this not update?" from the API, without reading server logs.
- The S2 load reuses the table, the route and the enum without a contract change.
- A new column or log cannot leak a secret into the history by accident, because the only text column holds codes this code writes.

### Negative

- A database outage at the start of a round now fails that round, even when the ERP is reachable. Before this change, the round could have copied data.
- A crashed round's record shows zero waits and stays `running` until another run starts.
- Debugging an unexpected failure still needs the server logs, because the record keeps only `unexpected` and the HTTP status.
- The table grows by about 24 rows a day. There is no retention policy yet.

## Alternatives considered

### Free-text error summary

This would be friendlier to read. It was rejected because exception and ERP messages can quote record data or credentials.

### Separate tables for sync and history load

This would give each feature an independent schema. It was rejected because PRD §7.1 defines one entity, and the administrator needs one history.

### Continue the round when the record cannot be written

This favors availability. It was rejected by decision D6 (Kaio, 2026-11-28): no round goes unrecorded.

## References

- Accepted on 2026-11-28 by Kaio Ruan da Silva Barros and Antônio Albuquerque (task reviewers), as Kaio relayed in the S1-13 session.

- `openspec/changes/archive/2026-11-28-record-erp-sync-runs/`
- `docs/changes/record-erp-sync-runs.md`
- [ADR-0003](0003-erp-integration-boundaries.md): the client retries once, and the round handles the rest. The run record counts both layers.
- PRD US-002, §4.2 and §7.1. DocuData task S1-13.
