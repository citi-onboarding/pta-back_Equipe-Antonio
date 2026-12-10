## Why

Triage PDFs have a recorded 90-day deadline but no physical purge. The customer privacy decision requires removing expired PDF bytes while preserving triage history and AI execution costs.

## What Changes

- Add a daily scheduler-only purge endpoint and a local operator command.
- Clear expired PDF bytes and replace the stored filename with `apagado`, retaining triage and AI execution records.
- Keep purged triages visible to authorized readers and return 410 for a purged file.
- Record each purge's timestamp and count without filenames or PDF contents.
- Document the scheduler operation and the user-deactivation decision in an ADR.
- **BREAKING**: expired triages previously disappeared from list/detail and file reads returned 404; a purged triage becomes visible in list/detail and its file returns 410 to its authorized reader.

## Capabilities

### New Capabilities

- `document-retention`: Enforce the triage PDF deadline, preserve audit history, expose the authorized post-purge state, and restrict the daily purge trigger.

### Modified Capabilities

- `document-triage`: change listing, detail, download and expiry behavior so purged terminal triages retain their authorized history and answer 410 on file download. The current source of these requirements is the active `add-document-triage` change because the capability has not yet been synchronized into `openspec/specs/`.

## Impact

- API: `POST /api/v1/document-triage/purge-expired`, `GET /api/v1/document-triage/{id}/file` 410, and existing list/detail semantics; generated OpenAPI changes with runtime schemas.
- Database: updates existing `triage_documents` rows using the existing `delete_after` index; no schema migration and no deletion of triage or `agent_runs` rows.
- Security: only `X-Sync-Secret` with `SYNC_CRON_SECRET` may invoke the purge; no user role may invoke it. Secret comparison is shared with ERP synchronization.
- Operations: daily scheduler configuration, local command, count-only logs, and an ADR. No new dependency or secret.
- Non-goals: historical spreadsheet cleanup, retention-period changes, PR publication, and scheduler configuration in Railway.
