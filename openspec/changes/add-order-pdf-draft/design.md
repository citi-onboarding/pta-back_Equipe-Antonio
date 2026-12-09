## Context

See proposal.md. Triage (ADR-0015) already stores the document, its type and, when a CNPJ lookup found exactly one, its customer. Run governance (ADR-0016) records runs, guards tools and reserves spending, but the purpose and the tool names are hardcoded for triage. Draft rules live in the orders module (ADR-0012) and order read visibility in ADR-0017. Modules cannot import each other.

## Goals / Non-Goals

**Goals:**

- Reuse the governance, spending, switch, hourly limit and draft rules; add no second Anthropic client, price rule or environment variable.
- Make "one draft per document" a database guarantee.
- Keep every decision about status, price and quantity in code.

**Non-Goals:**

- Changing how triage behaves.
- The items in the proposal's out-of-scope list.

## Decisions

**Composition in `src/app`.** `create-document-order-draft.ts` joins the triage repository, the product table and the orders service, as `create-document-triage-customers.ts` does. Rejected: a new module importing `orders` (breaks isolation). The router receives the use case; the use case knows nothing of HTTP and awaits a `beforePaidAnalysis` callback that the router builds from the upload limiter.

**Shared tool loop.** The model loop, provider failure mapping and stop-reason handling move from the triage analyzer to `src/shared/ai/claude-tool-loop.ts`, used by both analyses; S3-04 can reuse it. Rejected: copying the loop.

**Purpose-based policy.** The tool guard maps `document_triage` to the two customer tools and `order_extraction` to `searchCatalog`. Governance takes an optional purpose that defaults to `document_triage`, and a fixed server-written step for a reported instruction.

**Narrow structured output.** `{ lines: [{ printedText, printedCode, quantity, printedUnit, printedUnitPriceCents, candidateCodes }], maliciousInstruction }`, validated by Zod inside the governed operation. There is no field for discount, total, status or action.

**Server decides matching.** A pure function turns the validated output, the catalog rows and the codes the tool returned in the current attempt into lines and items. Limits come from the orders service, passed in by the composition, so `replaceItems` never receives a set it would refuse for them. `replaceItems` receives codes and quantities only.

**Catalog search.** A pure ranking by normalized tokens over active products, top 8, no price. Rejected: the existing product search, a whole-string substring match that fails on printed descriptions.

**Claim table.** `order_imports` has the document id as primary key and a claim token; `order_import_lines` alone cannot prevent two drafts, because the draft exists before the first line. A claim can be taken over only when unfinished and older than 8 × the provider timeout (4 turns × 2 attempts) plus 5 minutes. A failure before the order is attached deletes the claim; after it, the claim keeps the order id and becomes claimable at once. Two short transactions cross the modules, outside the model call: the draft (with its first status change) and the link to the claim; then the items, the lines and the end of the import, which also checks the claim token. The orders module exposes the order write with an injected step that runs in the same transaction; the application passes the order-import write as that step, as ADR-0025 does with the triage recovery. A draft that already has items keeps them: with the second transaction atomic, those items were put by hand. After the claim, the draft it carries is checked again (owner, customer, `DRAFT`). Rejected: one database transaction around the whole use case (it would span the model call).

**No foreign key to the document.** The lines and the claim outlive the PDF, which expires after 90 days. Both cascade with the order.

**90-day retention of printed text (D9).** `order_import_lines.printed_text` is nullable and shares the 90-day retention (`triage_documents.delete_after`) of its source PDF, while `product_code`, `quantity`, `unit`, `printed_unit_price_cents` and `status` stay with the order. `OrderImportRepository.lines(orderId, now)` checks the source `triage_documents` row (using an index on `order_import_lines.triage_document_id`) and returns `printedText: null` whenever `delete_after <= now`, the document row no longer exists, or `printed_text` is already `NULL` — both in `GET /api/v1/orders/{id}/import-lines` and in the reuse path `existing(...)` of `create-document-order-draft.ts`. `OrderImportRepository.purgeExpiredPrintedText(now)` updates `order_import_lines` to `printed_text = NULL` where `printed_text IS NOT NULL` and the source `triage_documents` row has `delete_after <= now` or is absent, returning the cleared row count for the daily 90-day purge routine (S3-15), without adding a new CLI script or HTTP route in this change.

**ERP price is not stored in the lines.** It is read from the order item, or from the product when the product is out of the order.

**Eligibility before paying.** `assertCanDraft` is extracted from `createDraft` with no behavior change.

An ADR records the tool, the matching rules, the claim, the cost ceiling and the planning decisions D1–D9.

## Risks / Trade-offs

- [Prompt injection] → no price or action field, one read-only tool, items carry code and quantity only.
- [One wrong candidate passes as matched] → the printed excerpt sits beside the product for the seller to check.
- [Process dies between creating the draft and attaching its id] → both are one transaction; nothing remains.
- [Seller edits the draft between attempts] → a draft with items keeps them; the lines are still stored. A seller who emptied the draft by hand gets it filled again.
- [Hourly limit shared with uploads] → accepted (D8).
- [Printed text carries raw PDF excerpt] → readable only by SELLER and MANAGER during the PDF's 90-day retention; hidden as `null` once `delete_after` passes or the PDF is deleted, and physically cleared to `NULL` by `purgeExpiredPrintedText` (D9).
- [Conflicts with #51 and #52] → small edits to shared files; after a merge, rebase, adopt the new `beforeModelCall` return value, renumber the ADR and regenerate the contract and client.

## Migration Plan

Additive migration `20261208000000_add_order_import` creates two tables (`order_imports` and `order_import_lines`, with nullable `printed_text` and an index on `triage_document_id`). Rollback is deploying the previous version; the tables stay unused. The feature follows `AI_TRIAGE_ENABLED`.
