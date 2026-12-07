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

**Claim table.** `order_imports` has the document id as primary key and a claim token; `order_import_lines` alone cannot prevent two drafts, because the draft exists before the first line. A claim can be taken over only when unfinished and older than 8 × the provider timeout (4 turns × 2 attempts) plus 5 minutes. A failure before the order is attached deletes the claim; after it, the claim keeps the order id and becomes claimable at once. Rejected: one database transaction around the whole use case (it would span the model call and cross two modules).

**No foreign key to the document.** The lines and the claim outlive the PDF, which expires after 90 days. Both cascade with the order.

**ERP price is not stored in the lines.** It is read from the order item, or from the product when the product is out of the order.

**Eligibility before paying.** `assertCanDraft` is extracted from `createDraft` with no behavior change.

An ADR records the tool, the matching rules, the claim, the cost ceiling and the planning decisions D1–D9.

## Risks / Trade-offs

- [Prompt injection] → no price or action field, one read-only tool, items carry code and quantity only.
- [One wrong candidate passes as matched] → the printed excerpt sits beside the product for the seller to check.
- [Process dies between creating the draft and attaching its id] → one empty draft can remain; accepted and recorded.
- [Hourly limit shared with uploads] → accepted (D8).
- [Printed text outlives the PDF] → readable only by SELLER and MANAGER; retention undefined (D9), recorded in the privacy document.
- [Conflicts with #51 and #52] → small edits to shared files; after a merge, rebase, adopt the new `beforeModelCall` return value, renumber the ADR and regenerate the contract and client.

## Migration Plan

Additive migration `20261208000000_add_order_import` creates two tables. Rollback is deploying the previous version; the tables stay unused. The feature follows `AI_TRIAGE_ENABLED`.
