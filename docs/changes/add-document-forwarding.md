---
change_id: add-document-forwarding
date: 2026-12-09
status: in-progress
owners: [Alam Guilherme]
tags: [triage, ai, authorization, retention, S3-18]
related_adrs: [ADR-0034]
openspec_change: openspec/changes/add-document-forwarding/
---

# S3-18 forward an other document to finance or the manager

## Objective

A PDF that triage classifies as `other` no longer stays with its seller: the
analysis suggests a destination with a short summary, and the uploader
confirms a forward that appears in the queue of finance or the manager
(US-024, RN-19, F24).

## Change made

- The same governed classification run returns `summary` (at most three lines)
  and `forwardTo` for an `other` document. The server validates both
  (`forwardingOf` in `document-triage.service.ts`); an invalid answer keeps the
  classification, stores `forwarding: null` and logs only
  `TRIAGE_FORWARDING_INVALID` with the document id. `triageResultSchema` gains
  an optional `forwarding`; results stored earlier keep parsing.
- Migration `20261209120000_add_document_forwards`: one row per triage document
  (primary key), `destination` limited to `FINANCE`/`MANAGER`, the summary
  (400 characters), sender, time and the triage `delete_after`.
- New routes under `/api/v1/document-forwards` (own router, schemas, repository
  and OpenAPI registration in `src/modules/document-triage/`): confirm, list
  received or sent (20 per page), forward state of an own triage, forwarded PDF.
  The triage routes are unchanged and FINANCE is not added to them.
- `purgeExpiredTriageData` calls `purgeExpiredSummaries` after the order-line
  text and contract excerpts and before the PDF bytes.
- The 410 of the triage file route became `goneProblem` in the repository file,
  used by both file routes.

## Resulting behavior

- A confirmed forward records one row with sender, destination, server time and
  the stored summary (null for older documents). The same destination again
  answers 200 with the existing row; another destination answers 409
  `document-already-forwarded`; a document that is not a classified `other`
  answers 409 `document-not-forwardable`.
- A missing, foreign or expired triage answers the same 404. FINANCE and ADMIN
  cannot forward; ADMIN is refused on every new route.
- `received` shows MANAGER and FINANCE only forwards addressed to their role;
  `sent` shows SELLER and MANAGER their own. The PDF is delivered only to the
  sender and the destination role, and never at or after `delete_after`
  (410 `O arquivo foi apagado depois de 90 dias`).
- From `delete_after` on, a list returns `summary: null`, `fileName: "apagado"`
  and `fileAvailable: false` even before the purge runs.
- At the deadline the daily purge clears the summary of the forward and of the
  stored result; destination, sender and date stay.
- The log of a forward carries `DOCUMENT_FORWARDED`, the document id and the
  destination only.

## Impact

- API: optional `forwarding` in `DocumentTriageResult` and four new routes; the
  web S3-18 PR consumes them. `openapi.json` regenerated.
- Database: additive migration; nothing existing changes.
- Security: finance gains access to forwarded PDFs only, through the new routes
  (ADR-0034). MANAGER still reads every triage, as before.
- AI: the instruction now allows a summary of an `other` document; same run,
  same budget and records. The server drops the summary and the suggestion
  (`forwarding: null`) when the model flags instructions inside the PDF, and
  drops a summary that carries an e-mail or 11 or more digits (CPF, CNPJ,
  phone, account); the document stays forwardable, without a summary.
- Compatibility: older stored results and the existing triage contract are
  unchanged.

## Validations executed

Node 22.23.5, `pnpm` 12.5.1, on the branch tip before this document:

- `pnpm format:check`: all files use Prettier style.
- `pnpm verify` (typecheck, lint, unit tests, architecture, `spec:validate`,
  `openapi:check`, `skills:check`): exit 0.
- `pnpm test:coverage`: 92 files, 1,907 tests passed; all files 92.96%
  statements, 89.79% branches, 92.04% functions, 94.04% lines (thresholds met).
- `pnpm build`: exit 0.
- `pnpm test:integration`: 41 files, 1,019 tests passed.
- `pnpm test:container`: the first run failed applying migrations in the
  container ("Schema engine error", before any test), the repeat passed
  ("All migrations have been successfully applied", "Production container smoke
  test passed").
- `pnpm exec openspec validate add-document-forwarding --strict`: valid.

## Related artifacts

- Proposal: `openspec/changes/add-document-forwarding/proposal.md`
- Design: `openspec/changes/add-document-forwarding/design.md`
- Spec: `openspec/changes/add-document-forwarding/specs/document-forwarding/spec.md`
- Tasks: `openspec/changes/add-document-forwarding/tasks.md`
- ADR: [ADR-0034](../adr/0034-forward-other-documents-by-role.md)

## Usage

Uploader: `POST /api/v1/document-forwards` with
`{ "documentId": "<uuid>", "destination": "FINANCE" | "MANAGER" }` after reading
`GET /api/v1/document-forwards/{documentId}` (`canForward`). Finance and
manager: `GET /api/v1/document-forwards?box=received`, then
`GET /api/v1/document-forwards/{documentId}/file`.

## Implementation notes

- The ADR number is 0034: on 2026-12-09, 0028 to 0033 were taken by `develop`
  and the open pull requests.
- The change was written on top of the S3-15 pull request (#58); after #58
  entered, the base became `develop` and `develop` was merged in.
- Forwarding is for `other` documents classified before this change as well, but
  they carry no summary. A forward cannot be changed.
- The `document-triage` capability is not synchronized into `openspec/specs/`
  yet, so the new behavior is an ADDED capability, `document-forwarding`.
- Scope audit fixes (2026-12-09): the forward stores `forwarded_by_role`, so a later role change of the sender does not alter the lists; a result whose model flagged `maliciousInstruction` carries `forwarding: null` (no summary and no suggestion; changed by Antonio's review of 2026-12-09, see below), so the PDF can neither choose the queue nor write the text the queue shows. Rolling back the migration must not drop `document_forwards`: the daily purge reads it, and dropping it would stop expired PDFs from being deleted. Revert the code first, or keep the table.
- Review fixes (2026-12-09): malformed model `summary` or `forwardTo` no longer
  fails the entire classification; it drops only `forwarding`. The retention
  path also clears a summary if classification finishes after PDF purge, and
  the queue masks the original file name at the deadline. Focused unit tests,
  typecheck, lint and strict OpenSpec validation passed. The added PostgreSQL
  regression test still needs CI because no container runtime was available in
  the review environment.
