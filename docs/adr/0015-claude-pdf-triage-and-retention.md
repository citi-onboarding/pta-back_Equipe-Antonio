---
title: ADR-0015
status: accepted
date: 2026-12-01
owners: [Kaio]
tags: [ai, documents, privacy, database]
supersedes: null
superseded_by: null
---

# 0015: Read triage PDFs with Claude and retain originals in Postgres

## Context

S2-13 must classify both text and scanned order or contract PDFs, identify a
customer only against the local ERP copy, and let an authorized person review
the original and the provisional result. The card chooses Claude over the
prototype's Gemini API and a `bytea` column over a separate file store. A PDF
may contain personal data and adversarial instructions. ADR-0010 records the
planned international transfer and leaves legal and provider-retention choices
to DistriLux and Antonio.

The S2-14 run recorder, tool guard, structured-output retry and spending guard
are not present on the branch used for this decision. S2-13 can define and test
its integration port, but cannot claim their behavior or enable model calls in
the production composition until S2-14 is integrated.

## Decision

- Accept one PDF of at most 10,000,000 bytes and 30 pages. Parse the page tree
  locally only to enforce the limit; send the original PDF as a base64
  `document` block to Claude for text or scanned-page interpretation. There is
  no local OCR or page rendering.
- Use the official Anthropic TypeScript SDK with a server-only key, explicit
  timeout, `maxRetries: 0`, `tool_choice: auto`, strict read-only customer tools
  and `output_config.format` for a structured final answer. The application
  validates the answer again with Zod and verifies any selected CNPJ against
  permitted local customer records. No PDF instruction can cause a business or
  ERP write.
- Store the original bytes, SHA-256 digest, owner, result and `delete_after`
  in a new additive `triage_documents` Postgres table. The read routes exclude
  records at or after the 90-day deadline and exclude internal `processing`
  rows. Physical deletion remains a Sprint 3 task. Separate POSTs create
  separate records even for identical bytes.
- An upload action confirms storage for 90 days and the planned provider
  transfer. The classification is provisional; any later business action needs
  a person's confirmation. Until DistriLux and Antonio decide the transfer
  and Anthropic retention conditions, testing uses synthetic PDFs and
  recorded responses only. The current production composition has no triage
  service while S2-14 governance is absent, so every upload is rejected with
  HTTP 503 before anything is stored.
- A missing key or a missing triage service rejects before storage, whether the
  PDF is readable or not. A structurally or semantically unreadable PDF is
  retained as `unreadable` with HTTP 201. Encrypted PDFs are answered as
  unreadable without calling the model, because the Claude API does not accept
  them. Refusal, a provider failure, a cut-off answer, an exhausted tool loop,
  invalid output after the S2-14 retry or a local customer lookup failure is
  retained as `failed`, without a business result, with HTTP 201. A budget
  refusal after insertion returns HTTP 503 and marks the document `failed`.
- The model call allows 16,000 output tokens, because reasoning cannot be turned
  off and counts inside the limit. An answer cut off at the limit is a failure
  and is not repeated, because it would be cut off again and cost twice. The
  answer of a tool turn goes back to the model unchanged, including its
  reasoning blocks. An invalid tool input goes back as an error result and the
  loop continues within four calls. The uploaded file name is stored but never
  sent to the model.
- A failed analysis is logged only as a category, the HTTP status and the
  provider request ID. The category is `auth`, `forbidden`, `not_found`,
  `rate_limited`, `timeout`, `connection`, `bad_request`, `provider_error` or
  `unexpected` for a provider failure, and `refusal`, `truncated`,
  `too_many_tool_calls`, `too_many_turns`, `invalid_output` or `unknown_tool`
  for an answer the service cannot use. The provider message is never kept,
  because it can quote the request.
- A customer is selected only for a CNPJ that the model looked up with the
  tool during the run, and the lookup compares digits, because the customer
  table keeps the CNPJ as the ERP sent it. A 14-digit CNPJ that the model
  answers without looking it up is looked up by the server in the caller's
  scope, with its own step, and the matches are only offered as options, never
  selected, not even when there is one. With no match, the options come from
  name searches, which ignore case and accents. How often the model skips the
  tool at each `effort` is measured on the 18 documents.

## Consequences

### Positive

- One bounded PDF path supports scanned and text documents without maintaining
  a local OCR service.
- The original and provisional result share the same database ownership and
  read restrictions. The 90-day read deadline applies before the purge job.
- The model cannot assign a customer from its own unverified text, and the
  production composition fails closed while run governance is missing.

### Negative

- Large `bytea` values increase database, backup and application memory use;
  the parser bounds upload memory and list/detail queries do not select bytes.
- The PDF and permitted local customer matches are planned to cross an
  international boundary. The controller's legal basis and provider retention
  decision remain open under ADR-0010.
- A process crash can leave an internal `processing` row until reconciliation
  or the Sprint 3 purge. It is hidden from all read routes.
- Deleting a user deletes that user's triages and stored PDFs (`ON DELETE
CASCADE`); the S2-14 run records keep their own `RESTRICT` reference.
- The feature cannot be declared complete from synthetic tests. It still needs
  S2-14 integration, a migrated Postgres test, authorized evaluation of the 18
  real PDFs and the task's human review.

## Alternatives considered

### Keep Gemini from the prototype

The S2-13 card chooses Claude for direct PDF reading and the new task contract.
Keeping Gemini would diverge from the agreed API and governance work.

### Add local OCR or render every page

That adds image-processing complexity and does not address the model's
read-only tool boundary. The task limits local PDF work to validation and page
counting.

### Store PDFs in a separate object store

That could reduce Postgres size, but adds storage authorization, retention and
operational contracts outside S2-13. The card calls for a `bytea` column.

## References

- [S2-13 OpenSpec change](../../openspec/changes/add-document-triage/)
- [ADR-0010: International transfer record](0010-international-data-transfer-record.md)
- [International transfer inventory](../privacy/international-data-transfer.md)
- [Anthropic PDF support](https://platform.claude.com/docs/en/build-with-claude/pdf-support)
- [Anthropic structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)
