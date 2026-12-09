## Context

Triage (S3-02) classifies an uploaded PDF as `order`, `contract`, `other` or unreadable in one governed model run. Orders become drafts (S3-05) and contracts become proposals (S3-03/S3-04); an `other` document has no next step. S3-15 purges PDF bytes, and text copied from them, at `delete_after` (90 days), while keeping triage results and AI costs (ADR-0030).

## Goals / Non-Goals

Goals: a reviewable summary and suggestion for `other` documents without a second paid call; a human confirmation that records one forward per document; role queues for FINANCE and MANAGER; PDF access bounded by the forward and the retention deadline.

Non-goals: see the proposal.

## Decisions

- **D-A One paid call.** The classification run returns `summary` and `forwardTo` in the same structured output, required and nullable. The server keeps them only for `other`. Rejected: a second call only for `other` (doubles cost and steps for the same reading).
- **D-B Who confirms.** Only the uploader (SELLER or MANAGER) confirms, and the body must name the destination. The suggestion never pre-fills a write. Destination is a role, never a person.
- **D-C Retention.** The forward row copies `delete_after` from the triage. The purge clears `document_forwards.summary` and `result.forwarding.summary` for due documents before the PDF step (a failed step leaves the PDF for the next run, as S3-15 does). The response count stays "PDFs cleared".
- **D-D Idempotency.** `triage_document_id` is the primary key; the insert is `ON CONFLICT DO NOTHING` after reading the triage `FOR SHARE` in one transaction. Same destination again answers 200 with the existing row; another destination answers 409.
- **D-E No summary.** Older `other` triages, and those whose summary was invalid, forward with `summary: null`.
- **D-F Queue scope.** `received` is only for MANAGER and FINANCE and filters by `destination = role`; `sent` is for SELLER and MANAGER and filters by the sender. A separate router keeps FINANCE out of `/api/v1/document-triage`.
- **Server validation of the summary.** Trimmed, 1–3 lines split on `\n`, each line 1–160 characters, no control characters except `\n`, at most 400 characters; `forwardTo` only with `documentType: other`. Any violation keeps the classification, sets `forwarding: null`, records the step "Resumo indisponível." and logs `TRIAGE_FORWARDING_INVALID` with only the document id.
- **404 versus 410.** The forward file route answers 410 for an expired or purged PDF because the forward stays visible to its readers; the triage file route keeps answering 404 for an expired-but-not-purged triage (hidden by its read scope). The difference is intended.

## Risks / Trade-offs

- The summary is derived content of a document that may be personal → instruction forbids identifiers and instructions, Zod limits, the server drops the summary of a PDF with instructions or with an e-mail or 11 or more digits, cleared at 90 days, never logged.
- FINANCE reading documents outside its forwards → role and destination in the query, 404 for any other id, tests for every role.
- Double click or two tabs → primary key and conflict-free insert, concurrency test.

## Migration Plan

Additive migration `add_document_forwards`. Rollback: drop the table; older code ignores `forwarding` in stored results only if its schema strips unknown keys, which Zod `object` does.

## Open Questions

For Antonio (Gate 1, defaults apply): may the model write the summary (G1-1); summary cleared with the PDF (G1-4); one forward per document (D-D).
