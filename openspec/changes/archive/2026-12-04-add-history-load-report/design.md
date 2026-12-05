## Context

See `proposal.md` (Why). S2-10 (ADR-0018, spec `legacy-history-load`) writes, in one transaction, a `sync_runs` row of kind `history_load`, one `history_load_counts` row per source file linked to that run, and one `history_load_issues` row per source-line decision keyed by generation digest, file, line, action and reason. Every count row of one run carries the same generation digest. Loaded lines are also recorded as issues with action `loaded` and reason `accepted`. Readers must select the latest completed run and filter issues by its generation (ADR-0018, Consequences).

## Goals / Non-Goals

**Goals:** a new module `src/modules/history-load/` with two ADMIN read routes that follow the existing ADMIN read pattern of `src/modules/agent-runs/` (router guarded by `requireRole("ADMIN")`, `sendValidated`, Zod query schema, OpenAPI registration) and the paging shape of `GET /api/v1/erp-sync/runs` (`page`, `pageSize`, `total`).

**Non-goals:** no write path, no migration, no change to the S2-10 command, writer or tables, no service layer (there is no business rule beyond selection, filtering and grouping, which are data access).

## Decisions

1. **Module layout.** `history-load.schemas.ts` (query and response Zod schemas), `history-load.router.ts` (HTTP only, depends on a reader interface), `history-load.repository.ts` (Prisma reads, receives the `Database`), `history-load.openapi.ts`. `src/app/create-app.ts` mounts the router at `/api/v1/history-load` after `authenticate`; `src/app/create-api-contract.ts` registers the paths with the `bearerAuth` scheme. The module imports only `src/shared`. _Alternative:_ adding the routes to `erp-sync` because `sync_runs` is shared — rejected: a different capability, and the module isolation rule forbids sharing internals.
2. **Latest completed run.** `findFirst` on `sync_runs` where `kind = history_load` and `result = completed`, ordered by `id desc`, the `max(id)` the production guide (`docs/operations/history-load-production.md`) uses to check a load; `started_at` comes from the operator's clock, so a later load can carry an earlier start (session review, 2026-12-05). Its counts come through the `historyCounts` relation; its generation digest is the digest of those count rows. A completed run without count rows is reported with a null generation, an empty file list and an empty issue list (defensive; the writer never commits one), so the response schema declares `generation` nullable. _Alternatives:_ `started_at desc, id desc`, the `erp-sync` pattern (first version) — replaced, because it can disagree with the guide's SQL; `ended_at` — rejected for the same reason.
3. **Problems per file.** One `groupBy` on `history_load_issues` by `source_file, action, reason` with `_count`, filtered by the generation digest and `action in (corrected, discarded, pending)`, ordered by file, action and reason. Because the issue key includes the line, each action/reason count equals the number of lines with that problem. Summing reasons is not a line count, though: a receivable line with two correction reasons appears in both, while the file's `corrected` count (from `history_load_counts`) counts each line once. The response keeps both.
4. **Issue page.** `findMany` + `count` with the same generation and action filter plus optional exact `sourceFile` and `reason`, ordered by `source_file, source_line, action, reason`, `skip = (page-1)*pageSize`, `take = pageSize`. The primary key starts with `generation_digest, source_file, source_line`, so the filter and order use it. The query parameters are named `file` and `type` (card), mapped to `sourceFile` and `reason`.
5. **Validation.** Query: `file` optional string 1–200; `type` optional `^[a-z][a-z0-9_]*$`, max 64; `page` int 1–100000 default 1 (as the order list); `pageSize` int 1–100 default 50. A `ZodError` from the query becomes the existing 400 validation problem. The length limits apply to the query only: the response schemas keep the reason pattern but no length cap, so a stored file name or reason outside the query limits is served instead of turning the response into a 500. Responses go through `sendValidated`, whose `z.object` strips undeclared keys. Reason codes are not an enum in the response: the preparation owns the list, so the response accepts any lowercase code and the web labels known ones.
6. **Empty state.** No completed run → `200 { run: null, files: [] }` for the report and `200 { run: null, items: [], page, pageSize, total: 0 }` for the issues. _Alternative:_ 404 — rejected: "no load yet" is a normal state the page shows with its own message, not a missing resource.
7. **Response shape.** Report: `{ run: { id, startedAt, endedAt, generation } | null, files: [{ sourceFile, read, loaded, corrected, discarded, pending, problems: [{ action, reason, count }] }] }`. Issues: `{ run: { id, generation } | null, items: [{ sourceFile, sourceLine, action, reason }], page, pageSize, total }`. The card asks for read, corrected, discarded and pending; `loaded` was added in the session review (2026-12-05) because the production check reads the loaded lines (`read = loaded + discarded + pending`, enforced by the S2-10 check constraint).

## Risks / Trade-offs

- [A load completes between the summary and the list request] → both responses carry the run id; the page reloads both on demand. Loads run by script, rarely, by the administrator.
- [Problem counts differ from the file's corrected count] → documented in the response schema descriptions and on the page labels (lines vs decisions).
- [Issue volume ≈ 25 thousand rows per generation, including `accepted`] → filtered by the indexed generation prefix; page size capped at 100.
- [No source values on the list] → decision D1 (Kaio, 2026-12-04): the administrator opens the original file at the reported line. Recorded in the pull request.

## Migration Plan

None: read-only routes over existing tables. Rollback is reverting the commits; no data changes.
