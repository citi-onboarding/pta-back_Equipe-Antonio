## Context

See `proposal.md`. `triage_documents.content` is non-null `bytea`; `delete_after` is indexed. Existing reads filter `delete_after > now`, and their stored result JSON can retain the original `fileName`. `agent_runs.document_id` is a logical reference without a foreign key. The ERP scheduler already compares hashed secrets with `timingSafeEqual`.

## Goals / Non-Goals

**Goals:** bounded, retryable removal of PDF bytes; no early removal; authorization before any database mutation; no filename in purge logs; a consistent `apagado` view after purge.

**Non-Goals:** changing the 90-day calculation, removing triage/AI records, user deletion implementation, or configuring the production scheduler.

## Decisions

1. Purge due rows in fixed-size transactions, ordered by `delete_after` and ID, selecting only rows still holding bytes. Each update is conditional on deadline and still-held bytes. Count only successful conditional updates. A failed transaction rolls back its batch; subsequent invocations resume. This uses the existing index. Full-row deletion was rejected because the task preserves history and costs.
2. Use empty `content` as the purged marker. Replace `file_name` with `apagado`; ensure read projections use the replaced name even if the older result JSON contains its original filename. Avoid a new nullable column or destructive migration. The original result JSON filename must also be scrubbed in the purge transaction to avoid retaining that metadata in the history payload.
3. Extract the ERP route's SHA-256 and constant-time comparison into `src/shared/http/`. Both modules use it. Mount the purge route before session authentication, as ERP run is mounted; this route has no ADMIN fallback. Local command invokes the same app-level purge composition without an HTTP secret. Secret and headers never enter logs.
4. The download route checks retention before serving bytes. A purged authorized row returns 410; an expired unpurged row remains non-downloadable until cleanup. List/detail retain terminal rows after purge. A seller's ownership check precedes distinguishing 410 from 404.
5. Users with AI executions remain undeletable through the existing `ON DELETE RESTRICT` foreign key. Operational offboarding uses deactivation, to be recorded in ADR-0030; implementing deactivation is outside this task.
6. S3-03 stores excerpts in `order_import_lines.printed_text` and supplies `purgeExpiredPrintedText(now)`. Invoke it before the PDF batch loop in both scheduler and local command, using the same instant. Its row count does not enter `{ purged }`, which counts PDFs only. If text cleanup fails, do not begin the PDF purge; retry the operation.
7. S3-04 stores PDF excerpts in `contract_proposals.evidence` and supplies `purgeExpiredEvidence(now)` for this task (ADR-0027). Invoke it after the printed text and before the PDF batch loop, with the same instant, in both scheduler and local command. It clears only `pending` and `discarded` proposals whose source is expired or missing; its count does not enter `{ purged }`.

## Risks / Trade-offs

- A deadline can be reached between daily runs → file reads refuse bytes immediately; the next run clears storage.
- Two runs can race → conditional updates and a transaction prevent double counting.
- A large backlog can outlast one invocation → fixed-size batches bound memory and each batch commits independently; the next invocation resumes.
- Old result JSON can contain the filename → scrub it with the row update and project the stored filename on reads.
- Backups retain historic bytes according to provider retention → document this operational limit without claiming that purge removes old backups.

## Migration Plan

Deploy the application after S3-02 with no schema migration. Antonio configures a daily scheduler call using the existing secret. For rollback, disable the new scheduler call and deploy the previous app; already purged PDF bytes cannot be restored by the application. Existing triage and AI records remain.
