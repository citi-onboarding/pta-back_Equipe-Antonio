---
title: ADR-0026
status: accepted
date: 2026-12-07
owners: [Bruno Rodrigues]
tags: [ai, orders, document-triage, privacy, rn-05, rn-10, rn-19]
supersedes: null
superseded_by: null
---

# 0026: Draft orders from PDF lines decided by the server

## Context

Customers send orders as PDF files. Triage (ADR-0015) says that a document is an
order; US-019 needs its lines turned into a draft at the ERP list prices. This is
an AI agent reading an untrusted customer document whose result writes an order
draft, under the run governance of ADR-0016 and the draft rules of ADR-0012.

## Decision

- **Only on request.** A SELLER asks for the draft of an own document; nothing is
  submitted. A second agent run, `order_extraction`, uses the triage key,
  switch, model, spending limit and hourly per-user limit. No new variable.
- **One read-only tool.** `searchCatalog` takes up to 50 descriptions and
  returns up to 8 active products each, with code, description and unit and no
  price. The tool guard refuses every other tool.
- **Narrow answer.** The structured output carries printed text, code, quantity,
  unit, unit price and candidate codes. It has no discount, total, status or
  action field, and the server's Zod schema refuses extra fields.
- **The server decides.** A printed code of the catalog wins; otherwise only
  candidates the search returned in that attempt count. None is `not_found`;
  two or more, an unknown printed code, an inactive product, a quantity outside
  1–9,999 or a different unit is `needs_review` and stays out of the draft.
  Units are never converted. `pç`, `pc` and `peça` are not taken as `UN`: the
  question is open with the client. A line without a unit is accepted only for a
  `UN` product. A metre-sold product enters marked for review. A repeated
  product enters once with the sum, all of its lines under review. Past 50
  products or the total limit, a product stays out and listed.
- **Prices.** Items carry code and quantity only; the order prices them from the
  portal's product table (RN-05). The printed price lives only in
  `order_import_lines`.
- **Inactive products.** The search offers only active ones, so an inactive
  product is `needs_review` only when the PDF prints its code, and `not_found`
  when it is only described.
- **One draft per document.** `order_imports` has the document id as primary key
  and a claim token. An unfinished claim is taken over only after 8 × the
  provider timeout (4 turns × 2 attempts) plus 5 minutes, 21 minutes by default.
  A failure before the order exists deletes the claim; after it, the claim keeps
  the order and the next request completes it.
- **Writes that cross modules.** Two short transactions, both outside the model
  call. The first creates the draft, its first status change (RN-12) and the
  link to the claim. The second writes the items, the lines and the end of the
  import, and checks the claim token: an attempt that lost the claim writes
  nothing. The orders module keeps its rules (portfolio, eligibility, list
  price, limits) and takes the order-import write as an injected step that runs
  in its transaction; the application composes both, as it already does for the
  triage recovery of ADR-0025. No module imports another.
- **Manual edits survive a retry.** Because the second transaction is atomic,
  items in the draft of an unfinished import were put by hand: they are kept,
  and only the lines and the end of the import are stored. After the claim, the
  draft it brings must still be the seller's `DRAFT` for the chosen customer;
  another customer answers 409 `document-customer-fixed`.
- **Customer.** The one triage identified; otherwise the seller names one of the
  own portfolio. Eligibility is checked before the model is paid.
- **Reading the lines and 90-day retention (D9).** SELLER and MANAGER with
  order visibility; not FINANCE, because `printedText` is document content.
  `order_import_lines.printed_text` shares the 90-day retention
  (`triage_documents.delete_after`) of its source PDF: reads hide it as `null`
  as soon as `delete_after` passes or the `triage_documents` row no longer
  exists, and `OrderImportRepository.purgeExpiredPrintedText(now)` clears
  `printed_text = NULL` in storage for the daily 90-day purge routine (S3-15).
  Product code, quantity, unit, printed unit price and status remain with the
  order.
- **Data sent to the provider.** The PDF, a second time, without its file name,
  plus the catalog code, description and unit the searches return.
- **Cost.** Each run reserves `AI_RUN_RESERVE_MICROS` (US$ 1.00 by default),
  which also stops further calls once spent, under `AI_SPEND_LIMIT_MICROS`,
  priced by the ADR-0016 table. The real cost per PDF was **not measured**; tests
  use synthetic PDFs and recorded answers, and a paid evaluation needs Antonio's
  approval.

## Consequences

### Positive

- The seller reviews a draft instead of retyping, and every printed line stays
  visible.
- Text in a PDF cannot change a price or send an order.
- A repeated or concurrent request cannot create a second draft.

### Negative

- A single wrong candidate is shown as matched; the printed excerpt beside the
  product is what lets the seller catch it.
- A seller who emptied an unfinished draft by hand gets it filled again on the
  retry.
- The orders module exposes a transaction step typed with the Prisma
  transaction client; a future change of the persistence layer touches both
  modules.
- Uploads and drafts share the hourly limit (10 by default).
- After 90 days (or once the source triage PDF is deleted), `printedText` is no
  longer available (`null`) and is cleared to `NULL` by the daily triage purge
  routine (S3-15); only the structured line fields (`productCode`, `quantity`,
  `unit`, `printedUnitPriceCents`, `status`) remain with the order.

## Alternatives considered

### Let the model choose among similar products

Rejected: a wrong choice would look like a read value.

### One database transaction around the whole request

Rejected: it would stay open during the model call.

### Write the order rows from the order-import repository

Rejected: it would copy the orders rules (RN-05 price, eligibility, RN-12
history) into another module.

### Search inactive products too

Rejected: it would offer the model products no order can take. A printed code
still identifies them.

## References

- OpenSpec change `add-order-pdf-draft` and
  [change summary](../changes/add-order-pdf-draft.md)
- ADR-0012, ADR-0015, ADR-0016, ADR-0017, ADR-0019
