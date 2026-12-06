## Why

S2-10 loads the legacy spreadsheets and records, per source file and line, what was corrected, discarded or left pending (RN-16), but nobody can see those records without database access. The administrator needs a read-only report of the last load to check it during acceptance testing, before the history feeds the dashboard and churn work.

## What Changes

- Add `GET /api/v1/history-load/report`: the latest completed history load (run id, start, end, generation) with, per source file, the read, loaded, corrected, discarded and pending line counts, and the lines per problem (action and fixed reason code) of that load's generation.
- Add `GET /api/v1/history-load/issues?file=&type=&page=&pageSize=`: one page of the corrected, discarded and pending lines of that generation (file, line number, action and reason code), ordered by file and line, filterable by file and reason code.
- Both routes are ADMIN-only, checked on the server after the session; every other role receives 403 and an anonymous caller 401.
- Responses are validated against their schemas before sending and carry only the declared fields: no contact name, phone or e-mail, and no source values from the spreadsheets.
- Without any completed history load, the report returns no run and no files, and the issue list is empty.
- Register both routes in the OpenAPI contract and regenerate `openapi.json`.

### Non-goals

- Running or retrying the history load from the API (it stays the S2-10 command).
- Returning the original field values of a source line: S2-10 stores only file, line, action and reason for each decision (decision D1, Kaio, 2026-12-04).
- Spreadsheet or PDF exports (kickoff: the report is on screen only).
- The Users and Synchronization screens (F29 and F30).
- Any database migration or change to the S2-10 preparation, tables or writer.

## Capabilities

### New Capabilities

- `history-load-report`: administrator-only reading of the latest completed history load: per-file counts, lines grouped by problem, and the paginated, filterable list of corrected, discarded and pending lines.

### Modified Capabilities

None. `legacy-history-load` already requires that per-file counts and line decisions are stored and attributable to their generation; this change only reads them.

## Impact

- **API:** two new read routes under `/api/v1/history-load`; new schemas in the generated `openapi.json`. No existing route changes.
- **Database:** read-only queries on `sync_runs` (`kind = history_load`, `result = completed`), `history_load_counts` and `history_load_issues`. No migration; the issue primary key (`generation_digest`, `source_file`, `source_line`, …) already serves the generation and file filters and the order.
- **Security:** ADMIN only, enforced by the session middleware and `requireRole` on each route; Zod validates the query and every response. The stored issue rows hold no personal data; the response schemas cannot carry contact fields.
- **Observability:** standard request logs only (method, path without query, status). No body or query value is logged.
- **Business:** gives the administrator and the acceptance session the RN-16 audit trail on screen; the web page is the sibling S2-11 pull request in `pta-web_Equipe_Antonio`.
- **Documentation:** `docs/changes/add-history-load-report.md`. No ADR expected: a local, reversible read route following the existing ADMIN read pattern (ADR-0018 already defines how readers select the latest completed generation).
