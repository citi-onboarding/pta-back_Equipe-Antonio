---
change_id: add-history-load-report
date: 2026-12-04
status: in-progress
owners: [Kaio]
tags: [history, admin, report, security]
related_adrs: [ADR-0018]
openspec_change: openspec/changes/add-history-load-report/
---

# Administrator report of the latest history load

## Objective

Let the administrator read, without database access, what the latest completed legacy history load (S2-10) read, corrected, discarded and left pending, per file and per problem, as RN-16 requires (task S2-11).

## Change made

- New module `src/modules/history-load/` with two ADMIN read routes:
  - `GET /api/v1/history-load/report`: the latest completed `history_load` run (id, start, end, generation) with, per source file, the read, corrected, discarded and pending counts and the lines per action and reason.
  - `GET /api/v1/history-load/issues?file=&type=&page=&pageSize=`: one page of the corrected, discarded and pending lines (file, line, action, reason).
- The repository selects the run by `started_at desc, id desc` among completed `history_load` runs and filters `history_load_issues` by the generation digest of that run's counts (ADR-0018). Loaded `accepted` decisions are never listed.
- The router uses `requireRole("ADMIN")` and `sendValidated`. Query validation is in Zod (`file` 1–200 characters, `type` a lowercase code of at most 64, `page` ≥ 1, `pageSize` 1–100 with default 50).
- `create-app.ts` mounts the router after the session middleware, `create-api-contract.ts` registers the paths, and `openapi.json` is regenerated.

## Resulting behavior

- An ADMIN gets the summary and the list.
- SELLER, MANAGER and FINANCE get 403, and an anonymous, unknown or expired session gets 401, without any read.
- Before any completed load, the summary is `{ run: null, files: [] }` and the list is empty with a total of zero. Failed, interrupted or running attempts and ERP synchronization runs never replace the latest completed load.
- A completed run without counts answers with a null generation and empty lists.
- Undeclared fields, such as contact data, are stripped before sending, and the published schemas declare no contact property.
- An invalid query answers 400 with a validation problem.

## Impact

- Additive API change: two new routes and two schemas in `openapi.json`. No migration, no change to the S2-10 command, writer or tables. The web page (sibling S2-11 pull request) consumes these routes.
- Decision D1 (Kaio, 2026-12-04): the list does not return the original field values of a line. S2-10 stores only file, line, action and reason; the administrator opens the source file at the reported line.

## Validations executed

On 2026-12-04, Node 22.23.2, pnpm 12.5.1:

- `pnpm format:check`: all files formatted.
- `pnpm verify`:
  - typecheck, lint;
  - `Tests 1036 passed (1036)`;
  - architecture `3 passed`;
  - OpenSpec `15 passed, 0 failed`;
  - `openapi:check`, skills.
- `pnpm test:coverage`: `Tests 1036 passed`; all files 93.42% statements and 94.38% lines; `history-load` module 100% lines.
- `pnpm test:integration`: `Test Files 25 passed`, `Tests 437 passed`.
- `pnpm build`: exit 0.
- `openspec validate add-history-load-report --strict`: valid.

## Related artifacts

- [Proposal](../../openspec/changes/add-history-load-report/proposal.md), [design](../../openspec/changes/add-history-load-report/design.md), [tasks](../../openspec/changes/add-history-load-report/tasks.md), [spec](../../openspec/changes/add-history-load-report/specs/history-load-report/spec.md).
- [ADR-0018](../adr/0018-legacy-history-generation-and-transaction.md): readers select the latest completed run's generation.
- ADR evaluation: no new ADR. It is a local, reversible read route that follows the existing ADMIN read pattern (`agent-runs`), and ADR-0018 already records the selection rule.

## Usage

Sign in as ADMIN and call `GET /api/v1/history-load/report`, then `GET /api/v1/history-load/issues?type=customer_unmatched&page=1` with the `Authorization: Bearer <token>` header. Without a completed `pnpm history:load` run, both answer empty.

## Implementation notes

- A problem count equals the number of lines with that action and reason; adding up the reasons is not a line count, because a receivable line can carry several correction reasons. The file's `corrected` count from `history_load_counts` counts each line once.
- The order of file names follows the database collation.
- The real generation has not been loaded in production yet (S2-10 pending), so the counts on the acceptance environment depend on that load.
