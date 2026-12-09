## Why

A PDF classified as `other` (a payment receipt, a letter, a bank notice) stays with the seller who uploaded it: nobody in finance or management learns that it exists. US-024 of the PRD asks for a short summary, a suggested destination and a human confirmation that puts the document in the chosen role's queue (task S3-18, F24).

## What Changes

- The triage analysis of a document classified as `other` also returns, from the same paid model run, a neutral summary of at most three lines and a suggested destination role (`FINANCE` or `MANAGER`). The server validates both and drops them (keeping the classification) when they break the limits. The suggestion never writes anything.
- The stored and returned triage result gains an optional `forwarding` object, present only for `other`. Existing keys and older stored results are unchanged.
- New routes under `/api/v1/document-forwards`: the uploader confirms one forward per document to a role; FINANCE and MANAGER page through the forwards addressed to their role; the sender pages through the forwards they sent; the forward's PDF downloads only for the sender or the destination role and only while retained; the uploader reads the forward state of an own triage.
- The daily purge (S3-15) clears the forward summary, and the summary inside the stored triage result, together with the PDF; destination, sender role, sender and date remain.

## Capabilities

### New Capabilities

- `document-forwarding`: summarize and suggest a destination for an `other` document, record a human-confirmed forward to a role, expose role queues and the sender's list, authorize the forwarded PDF, and expire the summary with the PDF.

### Modified Capabilities

None. The triage result gains an optional key, specified here as an ADDED requirement, because the `document-triage` capability has not been synchronized into `openspec/specs/` yet (it lives only in unarchived changes).

## Impact

- API: optional `forwarding` in `DocumentTriageResult`; `POST /api/v1/document-forwards`, `GET /api/v1/document-forwards`, `GET /api/v1/document-forwards/{documentId}`, `GET /api/v1/document-forwards/{documentId}/file`; problem types `document-not-forwardable` and `document-already-forwarded`. Generated OpenAPI changes with the runtime schemas.
- Database: additive migration with table `document_forwards` (one row per triage document, cascade with it) and two indexes. No change to existing tables.
- AI: the triage instruction now allows a summary of an `other` document (derived document content, possibly personal). Same run, same budget, same `agent_runs` records. ADR required.
- Security: FINANCE gains access only to PDFs forwarded to FINANCE, through the new routes; the triage routes stay SELLER and MANAGER. ADMIN gets 403 on every new route. Logs carry fixed codes, ids and the destination only.
- Retention: the summary is cleared by the S3-15 purge at `delete_after`.
- Non-goals: e-mail, WhatsApp or notices; approval, discount or ERP send; changing or cancelling a forward; forwarding to a named person; a second AI call for older documents; narrowing MANAGER's existing triage access; web and mobile screens (separate PRs).
