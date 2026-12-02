---
change_id: add-document-triage
date: 2026-12-01
status: in-progress
owners: [Kaio]
tags: [ai, documents, privacy, api]
related_adrs: [ADR-0010, ADR-0015]
openspec_change: openspec/changes/add-document-triage/
---

# Document triage for orders and contracts

## Objective

Let sellers and managers upload a PDF and inspect a provisional classification,
verified local customer match, safe steps and the original file without giving
the AI authority to create an order or contract.

## Change made

- Added the `document-triage` OpenSpec change, the four authenticated routes,
  Zod response schemas and generated OpenAPI contract.
- Added a bounded multipart parser, PDF signature and page-count checks, safe
  filenames and a new additive Prisma `triage_documents` migration. The
  repository stores PDF bytes and a 90-day deadline, and filters list, detail
  and download by role, owner, expiry and terminal state.
- Added a Claude adapter with a full base64 PDF block, structured output,
  read-only local customer tools and no SDK retries. The application validates
  the result and verifies a CNPJ against the caller's permitted customer scope.
- Defined a run-governance execution port tested with fakes. The production app
  has no S2-14 governance implementation; readable PDF analysis therefore
  returns 503 instead of invoking the model. The dependent integration is
  pending.
- After Antonio's review, name searches no longer return registry CNPJs to the
  model. An automatic customer match now requires an observed permitted CNPJ
  lookup in the current analysis and a final local match. Safe steps come from
  actual reading, tool authorization and query events, and terminal results
  persist those steps for later detail reads.
- Multipart filenames now use UTF-8, retain safe Unicode and produce an ASCII
  download fallback with `filename*`. Server-authored observations and steps
  are Brazilian Portuguese; the model prompt requests a pt-BR reason. Fixed
  operational failure codes, document ID and duration are logged without raw
  PDF, provider errors or exception stacks. A failed terminal database write
  no longer returns HTTP 201. The spend-limit 503 uses the specified pt-BR
  message; malformed stored JSON and invalid document paths are handled safely.

## Resulting behavior

- Invalid media, signature, multipart shape, size or page count is rejected
  before storage or model execution. A missing Anthropic key returns 503 before
  storage.
- A PDF whose page tree cannot be read is stored as `unreadable` and returns
  HTTP 201 with its ID and the prescribed message. With injected synthetic
  analysis and governance, a valid PDF can be classified, stored and returned
  as a provisional result; model refusal or invalid output is stored as
  `failed` with HTTP 201.
- SELLER reads are restricted to the uploader; MANAGER may read all. FINANCE
  and ADMIN are forbidden. Expired or `processing` rows are absent from list
  totals and inaccessible by detail or file routes. The original is downloaded
  as a PDF attachment.
- One real Anthropic call was demonstrated on 2026-12-02 with a synthetic PDF
  and a synthetic CNPJ (`pnpm triage:smoke`, `AI_EFFORT=medium`, no database):
  two calls (`tool_use`, then `end_turn`), the `findCustomerByCnpj` tool ran,
  the CNPJ answered was the synthetic one, no call ended at the output limit and
  the estimated cost was US$ 0.0432. At `AI_EFFORT=low` the model answered
  without calling the tool. Audit entry, budget enforcement and the 18-document
  evaluation are **not yet demonstrated**. No real customer PDF was used.

## Impact

- The new table stores up to 10,000,000 bytes per upload. Deploy the additive
  migration before enabling the route; physical deletion remains in Sprint 3.
- Capacity admission is unresolved: `bytea` stores unreadable and failed PDFs
  as well as classified ones; 50 maximum-size PDFs already total 500,000,000
  bytes before database overhead. The actual Supabase plan and use must be
  measured before selecting a global budget or another storage policy.
- The new API contract is intended for S2-26. The endpoint is fail-closed for
  readable PDFs until S2-14's recorder, tool and spend guards are integrated.
- ADR-0015 records the Claude and Postgres decision. The international-transfer
  inventory remains explicit that real-PDF transfer and provider retention
  require DistriLux and Antonio's decision.

## Validations executed

### Antonio follow-up on the local diff

- The additional planning review passed after one correction; the OpenSpec
  matrix has 54 scenarios. The independent local Portão 2 initially rejected
  four issues and then passed the corrected A2/A3/A5/A6/A7 diff in a limited
  conference. This is not human PR approval.
- After the final name-search fallback fix, coverage passed 35 files and 517
  tests with one worker and a 30-second test timeout to accommodate slow local
  execution: 94.41% statements, 91.71% branches and 95.85% lines. The 62
  focused triage tests also passed. Full ESLint, TypeScript, build, Prettier,
  strict OpenSpec and OpenAPI checks passed on the final code; architecture and
  skills checks passed before the last focused correction. The PR's CI still
  refers only to commit `5bd8efe`.
- Integration against PostgreSQL is not claimed for this diff. The broad attempt
  became inconclusive when local dependencies disappeared, and the focused
  retry could not reach Docker Desktop's Linux daemon. The integration and
  container results below belong to `5bd8efe`.

### Original implementation at `5bd8efe`

- Node 22.23.2: `prettier --check .` reported `All matched files use Prettier code style!`; `tsc --noEmit` and `eslint .` exited 0. The final lint fix changed only a test mock; its 22 focused tests, ESLint and Prettier passed again.
- `vitest run --exclude '**/*.integration.test.ts'`: 35 files and 504 tests passed.
- `vitest run --coverage --exclude '**/*.integration.test.ts'`: 504 tests passed; total coverage 94.35% statements, 91.23% branches, 95.90% lines.
- `vitest run tests/architecture`: 3 tests passed. `openspec validate --all --strict --no-interactive`: 8 passed, 0 failed. `check-openapi.ts`, `check-agent-skills.mjs`, `tsc -p tsconfig.build.json` and `prisma validate` exited 0; Prisma reported a valid schema.
- `vitest run --config vitest.integration.config.ts`: 12 files, 212 tests passed against migrated Postgres in Docker. The focused triage repository test passed again after the final expiry assertion.
- `node scripts/test-container.mjs`: `Production container smoke test passed.` The runtime image applied all 15 migrations, including `20261201000000_add_triage_documents`, and passed its health and documentation checks.
- CI later passed on `5bd8efe`; the local Antonio follow-up has no CI result.
  A real Anthropic call, S2-14 integration and the task's human approval remain
  pending.

## Related artifacts

- [Proposal](../../openspec/changes/add-document-triage/proposal.md)
- [Document-triage spec](../../openspec/changes/add-document-triage/specs/document-triage/spec.md)
- [Design](../../openspec/changes/add-document-triage/design.md)
- [Tasks](../../openspec/changes/add-document-triage/tasks.md)
- [ADR-0015](../adr/0015-claude-pdf-triage-and-retention.md)
- [Privacy inventory](../privacy/international-data-transfer.md)

## Usage

Configure `ANTHROPIC_API_KEY` on the server. Optional `AI_MODEL`, `AI_EFFORT`
and `AI_REQUEST_TIMEOUT_MS` are documented in `.env.example`. An authorized
SELLER or MANAGER submits one multipart field named `file` to
`POST /api/v1/document-triage`; they can use the list, detail and file routes
with their session bearer token. Readable analysis remains unavailable in the
production composition until S2-14 governance is connected.

## Implementation notes

- S2-14's planned helpers and tables are absent from this branch; the port
  remains an integration contract, not an audit or cost-limit implementation.
- A process interruption can leave an internal `processing` row. Read routes
  hide it; cleanup or reconciliation requires a follow-up task.
- The Claude conversation retains the original base64 PDF across up to four
  model calls per analysis; this has an upper-bound transfer and memory cost
  documented in the task review. No prompt cache or retention policy was
  changed in this follow-up.
- PR #21 (S2-02) was merged into `develop` on 2026-12-02 and `develop` was
  merged into this branch. The schema, generated client, composition and
  OpenAPI files were reconciled (the generated files were regenerated, not
  merged by hand). This ADR is 0015, because 0012 and 0014 belong to S2-02 and
  0013 is reserved for S2-15, and the migration follows `add_orders`. No applied
  migration was edited.
- The model call allows 16,000 output tokens, returns the answer of a tool turn
  unchanged, sends a fixed `title` instead of the file name, and answers an
  invalid tool input with an error result. The tool loop stops at four calls.
  The failure log has a category, never the provider message.
- `observations` carries one fixed sentence when the model reports an
  instruction inside the PDF; it never carries a part of the PDF. The card's
  example shows the instruction text itself, so this deviates from it, to keep
  the PDF text out of every result. Antonio decided on 2026-12-02 to keep the
  fixed sentence.
- A customer is selected only for a CNPJ that the model looked up with the
  tool. When it skips the tool (it did at `AI_EFFORT=low` in one smoke run),
  the server looks the answered CNPJ up in the caller's scope and only offers
  the matches as options (Antonio's decision of 2026-12-02); with no match the
  options come from name searches, which now ignore case and accents. The
  analyzer did not change. Measure on the 18 documents how often the tool is
  skipped at each `effort`.
- No real customer document may be sent to Anthropic until the controller and
  Antonio decide transfer and provider retention conditions under ADR-0010.

## Evaluation plan

Before viewing model answers, obtain one independent human label per document
for document type and customer outcome, including an explicit
`ambiguous/needs-human` label. After authorization, run the same 18 real PDFs
once at `low` and once at `medium` effort. Report type accuracy, verified
customer match or appropriate abstention, token usage and estimated cost by
effort level with anonymized document identifiers. Keep the hidden prototype
answer key outside prompts and training, and do not publish PDF text, CNPJs or
contacts. Until authorization and S2-14 run accounting exist, this evaluation
is pending and synthetic regression tests are reported separately.
