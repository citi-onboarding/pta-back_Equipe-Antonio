## Why

Sellers and the sales manager currently open every incoming order or contract PDF to determine its type and customer. S2-13 gives them an auditable first classification, including scanned PDFs, while leaving customer choice and every business action to a person. The API contract is needed now so S2-26 can build the portal screen and the Sprint 3 document features can follow.

## What Changes

- Add authenticated PDF triage: upload, classification with reason, CNPJ verification against the locally synchronized customer records, human-selectable alternatives, safe observations and process steps.
- Add seller-owned or manager-wide listing, detail and attachment download. A seller's customer lookup stays within that seller's portfolio. Expired triages become unreadable at 90 days even before the Sprint 3 physical purge.
- Add an additive `triage_documents` table holding the PDF and metadata, including a SHA-256 digest and `delete_after`. Every valid POST creates a separate triage. A missing Anthropic key returns 503 before storing anything; a readable, unreadable or model-failed upload returns 201 with its recorded state and ID.
- Add the Claude API adapter and server-only configuration. Only read-only local customer tools are available; PDF instructions cannot cause tool, ERP or business writes. Validate the structured result, avoid document content in logs and execution steps, and treat model refusal as failure.
- Specify the interface that S2-14's run recorder, tool guard, single format retry and spend guard will provide. Test S2-13 with fakes until S2-14 is implemented; do not claim its planned helpers exist. S2-26 will consume the triage response contract.
- Harden the provisional result after Antonio's review: prevent name-search data from becoming a document CNPJ, show only observed safe process steps, request Brazilian-Portuguese reasons, preserve safe Unicode filenames, and emit bounded operational failure codes without exposing document data.
- Record the Gemini-to-Claude, direct PDF reading and Postgres retention decisions in an ADR. Update the international-transfer inventory under ADR-0010. Use only synthetic PDFs and recorded model responses until DistriLux and Antonio decide the transfer and retention conditions for real PDFs; the 18-document real evaluation remains pending.

Non-goals: order drafting, contract creation, approval, ERP writes, portal UI, local OCR or page rendering, non-PDF uploads, automatic deletion and implementation of S2-14's independent audit endpoints.

## Capabilities

### New Capabilities

- `document-triage`: PDF upload, classification, customer identification, safe agent behavior, retention and authorized reading.

### Modified Capabilities

None. The existing authentication and customer-lookup behavior remains intact; the new capability uses their established boundaries.

## Impact

- **API:** four new `/api/v1/document-triage` operations and their Zod-generated OpenAPI schemas; S2-26 consumes the documented result/list contract.
- **Data:** new additive Prisma migration for `triage_documents`, including PDF bytes and 90-day expiry; physical purge is deferred to Sprint 3.
- **Security/privacy:** seller ownership and customer portfolio checks at the database boundary; manager-wide reads; 401/403/404 behavior; filename and PDF validation; no raw PDF, secret or personal document text in logs, errors or agent run steps. Actual transfer of real documents to Anthropic remains gated by the controller's decision.
- **Integration/observability:** official `@anthropic-ai/sdk` dependency, bounded request and typed failures; a planned interface with S2-14 for cost, steps, denied tools and one format retry. Recorded responses prove deterministic behavior but do not prove a real Anthropic call.
- **Capacity:** the existing 10 MB/90-day Postgres contract is unchanged pending a measured project size and a human decision on admission and physical cleanup. The current per-IP request rate does not bound stored bytes.
- **Documentation:** OpenSpec delta, ADR, change summary, privacy inventory update and an evaluation plan in the future PR draft.
