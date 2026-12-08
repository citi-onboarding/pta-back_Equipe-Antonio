## Why

Customers send orders as PDF files and the seller types every line again. Triage already says that a document is an order and, when it can, which customer it belongs to. What is missing is reading the lines and building a draft with catalog products at the portal's copy of ERP list prices, showing where the printed price differs (task S3-03, US-019).

## What Changes

- A seller can ask for a draft from an own PDF that triage classified as an order: `POST /api/v1/document-triage/{id}/order-draft` with an optional `{ customerCode }`, answering `201 { orderId, lines }`. Repeating the request returns the same draft.
- Every printed line is stored and listed as `matched`, `needs_review` or `not_found`, with the printed price beside the ERP price. Nothing disappears silently.
- `GET /api/v1/orders/{id}/import-lines` returns those lines to the screen (SELLER and MANAGER), returning `printedText: null` once the source PDF's 90-day retention has expired or the source PDF is gone.
- A second kind of agent run, `order_extraction`, with one read-only catalog search tool, recorded with cost and steps under the existing spending limit.
- The `purpose` value of `/api/v1/agent-runs` gains `order_extraction`.
- New migration with two new tables, `order_imports` and `order_import_lines`.

Outcome: the seller reviews a prepared draft instead of retyping it, and sends it, or not, through the existing submission.

In scope: the two routes, the line rules, the extraction run, the migration, an ADR and the privacy record.

Out of scope (non-goals): the screen (S3-06), the side-by-side comparison (F25), submitting or any ERP call, contract extraction (S3-04), triage hardening (S3-02), metre-to-roll conversion, hidden-text detection, learning from corrections, customer selection in triage, new environment variables, and any paid evaluation against the real API.

## Capabilities

### New Capabilities

- `order-pdf-draft`: turning a triaged order PDF into a draft order with every printed line classified against the catalog, on the seller's request.

### Modified Capabilities

None. The draft rules of `order-draft` are reused without change. The governance of agent runs still lives in the open change `govern-ai-agent-runs`, so what the new run purpose adds is specified under `order-pdf-draft`.

## Impact

- Business: removes retyping while the list price of the ERP copy still wins (RN-05) and nothing is sent without the seller (RN-10, RN-19).
- API: two new routes with new problem types; one added enum value on the administrator's run history. No existing request or response changes.
- Database: additive migration, new tables only.
- Security: an AI agent reads a customer document and the result writes a draft. High risk. The document is untrusted data, the only tool is read-only, the model output carries no price, discount or action, and access is limited by role, document ownership and portfolio.
- Privacy: the PDF is sent to the provider a second time, with catalog code, description and unit. Each line's `printedText` shares the source PDF's 90-day retention (hidden once `delete_after` passes or the PDF is removed, and cleared in storage by the 90-day purge routine), while product code, quantity, unit, printed price and status remain with the order.
- Observability: the run appears in the run history with tokens, cost and steps. Logs carry no document content.
- Documentation: new ADR, change document, international data transfer record, `openapi.json`.
- Coordination: open pull requests #51 (S3-02) and #52 (S3-01) touch some of the same files.
