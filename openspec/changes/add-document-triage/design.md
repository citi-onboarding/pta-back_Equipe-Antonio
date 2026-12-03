## Context

See [proposal.md](proposal.md) for the outcome and [document-triage spec](specs/document-triage/spec.md) for observable behavior. The current backend (`origin/develop` `474b52c` on 2026-12-01) has Express session authorization, Prisma/Postgres, customer records synchronized from ERP, Zod/OpenAPI and a shared ERP client. It has no AI client, triage module, S2-14 run recorder or Anthropic dependency. The S2-14 DocuData card is planned, unassigned and names files under `src/shared/ai/`; those files are not present. ADR-0010 already records the planned international transfer and requires an inventory update when the data flow becomes implemented.

Kaio confirmed on 2026-12-01 that upload is the person's confirmation to store the PDF for 90 days and send it to Anthropic; the classification is provisional. Model refusal, timeout and a second invalid structured result leave the PDF as `failed` without a business result, and POST returns 201 with ID and status. A missing API key returns 503 before storage. Every POST creates a new triage even for identical bytes. An unreadable PDF returns 201 and the prescribed message. A seller's customer tools see only their portfolio. Reads stop at the 90-day deadline. Real customer PDFs remain excluded from testing until DistriLux/Antonio decide the transfer and Anthropic retention conditions.

## Goals / Non-Goals

**Goals:** preserve the existing `src/app` → `src/modules` → `src/shared` direction; keep upload authorization, validation, storage and AI execution separable and testable; expose a stable S2-26 contract; fail closed while S2-14's required governance implementation is absent; prevent provider failures from leaking PDF content or creating a business action.

**Non-Goals:** implement S2-14's audit list, global spending logic and migrations in this branch; accept non-PDF uploads; perform local OCR or image conversion; delete records automatically; send real customer PDFs before the controller's decision.

## Decisions

### 1. Composition and S2-14 boundary

Create `src/modules/document-triage/` for HTTP schemas, router, service and storage. Create `src/shared/ai/` only for the Claude transport and safe typed errors needed by this task. `src/app` composes the triage module with local customer reads and an injected `AiRunGovernance` port: admission/spend check, bounded step recording, allowed-tool execution and at most one format retry. The default runtime composition **fails closed with 503** if that port has no S2-14 implementation; tests can inject fakes and recorded model responses. Do not copy S2-14's proposed `agent-run-recorder.ts`, `tool-guard.ts`, `structured-output.ts` or `spend-guard.ts` into S2-13. Before integration, freeze the port's actual TypeScript signature with S2-14 and re-run Portão 1 if it changes an observable scenario.

Alternative rejected: importing `src/modules/customers/` from `document-triage` or creating S2-14's planned helpers here. The first violates module isolation; the second creates two owners for shared AI code and falsely presents a future capability as complete.

### 2. PDF intake, validation and page count

Use a bounded streaming multipart parser (candidate: `busboy`) configured for exactly one file and no arbitrary fields. Buffer only the capped file needed for database storage and base64 transmission; reject a stream over **10,000,000 bytes**. Configure the parser limit one byte above the accepted limit and check the final byte count, because an exact-limit event alone can be ambiguous. Check MIME and the first five bytes `%PDF-` before parsing. A PDF page-tree parser (candidate: `pdf-lib` `PDFDocument.load()`/`getPageCount()`) counts pages; it does not extract text or render images. Accept 1–30 pages; 31+ gets 413. A PDF-signed file with an unparseable or empty page tree is retained as `unreadable` with `page_count = NULL` and does not reach Claude. Treat encrypted PDFs as unreadable unless a separately authorized change adds decryption. Record the exact dependency choice and version after the Red, when a test demonstrates the need.

Alternative rejected: count `/Type /Page` byte sequences or trust a client-supplied page count. Both can be wrong for compressed, incremental or malicious PDFs. Extracting or rendering pages locally is outside this task.

### 3. Durable state and compatibility

Add a single additive `triage_documents` migration with UUID ID, uploader UUID, safe filename, byte length, nullable page count, SHA-256 hex, PDF `Bytes` (`bytea`), status, nullable document type and customer code, nullable JSON result, `created_at` and `delete_after`. `processing` is an **internal** status between insertion and a terminal `classified`, `unreadable` or `failed`; list items and totals, detail and file queries must filter it out until it reaches a terminal state. Store the file before the model call as the card requires, then write a terminal result after validation. Catch provider/guard failures and set `failed` without a business result. Distinct POSTs always create distinct IDs. Index `(uploaded_by_user_id, created_at DESC, id DESC)` and `(created_at DESC, id DESC)` for filtered listing, plus `delete_after` for the Sprint 3 purge. Keep the old schema and routes untouched.

If the process dies between insertion and terminal update, an internal `processing` row may remain until a later reconciliation/purge. It stays inaccessible to list/detail/download and expires after 90 days. An explicit recovery policy can be added with S2-14 or the deletion task; the branch must not report such a row as classified or as a completed execution. A normal thrown error from the local customer lookup after analysis marks the PDF `failed`, returns 201 with its ID and no business result. Prefer a bounded, well-tested attempt to mark `failed` on other normal thrown errors.

Alternative rejected: hold a database transaction open during the network call. That would retain a connection/lock for the model latency and cannot safely cover a process crash. Initializing a row as externally visible `failed` would show a false failure while analysis is running.

### 4. Authorized reads and expiry

Use `requireRole` and the existing session middleware on all routes. The repository query itself constrains SELLER by `uploaded_by_user_id` and MANAGER by no uploader filter, with `delete_after > now` and a terminal `status` in list, count, detail and file queries. Foreign, expired and in-flight IDs therefore answer 404 for detail/file. List uses page 1 by default, fixed 20 rows, `created_at DESC, id DESC`, and `totalPages = ceil(total/20)` (zero when empty). Read bytes only in the file query, never in list/detail selects. Escape and restrict filename characters before storing; build an attachment header without CR/LF, quotes or path separators. Use the same controlled clock for creation and expiry tests.

Alternative rejected: fetch all rows and filter in memory. It can leak counts or bytes and would not scale safely.

### 5. Customer confirmation and output boundaries

The model receives the PDF as a base64 `document` block with `media_type: application/pdf`, read-only tools `findCustomerByCnpj` and `searchCustomers`, `strict: true`, and `tool_choice: auto`. Its validated structured final output distinguishes a readable classification from an explicit inability-to-read outcome; the latter becomes `unreadable` even when the local page parser found a valid page tree. Refusal, timeout and invalid output remain `failed` under the separate failure policy. Tool arguments and results are validated locally; no unknown tool name executes. The prompt labels PDF text as untrusted data and asks for a safe malicious-instruction indicator. A normalized 14-digit CNPJ from the PDF is checked again by code against the permitted local customer scope before selecting a customer, but only when the model looked that CNPJ up with the tool during the run. A CNPJ the model answers without looking it up is looked up by the server in the same scope, adds its own query step, and its matches are only offered as options; with no match the options come from name searches. The CNPJ lookup compares digits, because the customer table keeps the CNPJ as the ERP sent it. Name search ignores case and accents, as the portal's customer search does, and returns only bounded permitted options; a duplicate/absent/out-of-scope CNPJ never silently selects a company. `observations` carries one fixed server-authored sentence when the model reports an instruction inside the PDF; it never carries a part of the PDF, and the execution step summaries remain generic and contain no PDF excerpt or personal contact detail.

Alternative rejected: trust a model-returned customer code or name similarity alone. The two Palmares documents in the source inventory have different CNPJs despite similar names.

### 6. Anthropic adapter and error handling

Use the official `@anthropic-ai/sdk` with server-only `ANTHROPIC_API_KEY`, `AI_MODEL` default `claude-opus-5-5`, explicit `AI_EFFORT` and positive `AI_REQUEST_TIMEOUT_MS`. Set `maxRetries: 0`, because S2-14 owns the single structured-output retry and run accounting. Use `output_config.format` for final JSON, validate it with Zod before storage, and treat `stop_reason: refusal` as a typed failure. Preserve only safe error kinds across the boundary: `refusal`, `truncated`, `invalid_output`, `unknown_tool`, `too_many_tool_calls`, `too_many_turns`, and for a provider failure `auth`, `forbidden`, `not_found`, `rate_limited`, `timeout`, `connection`, `bad_request`, `provider_error` or `unexpected`. Ask for up to 16,000 output tokens, because reasoning cannot be turned off and counts inside the limit; an answer cut off at the limit is a `truncated` failure and is not repeated. Return the answer of a tool turn to the model unchanged, reasoning blocks included. Do not attach provider errors as `cause` or forward their message/body to the shared `problemHandler`, which logs unexpected error objects. The S2-13 execution port must provide the analyzer with safe events for each model response (model ID and input/output/cache token counts) and a tool authorization decision by tool name before any local query; no PDF, tool arguments/results or provider body enter those events. This lets S2-14 record usage, cost and allowed/denied tool steps across all calls and retries in one run. A missing key is checked before document insertion; an exhausted S2-14 budget after document insertion yields 503, a failed document record and a refused run without calling Anthropic.

The tool event includes whether the requested name is declared. Unknown names are replaced by the fixed `unknown_tool` code before reaching S2-14, so a model-generated name cannot carry PDF text into the run log. The code denies an unknown name even if a test governance adapter returns allow.

Alternative rejected: SDK auto retries or parsing raw error bodies in the router. Both could duplicate cost and leak document content. For Opus 5.5, the [official migration guide](https://platform.claude.com/docs/en/models/opus-5-5/migration-guide) rejects forced tool choice; `auto` and strict tool schemas are supported. The exact SDK request types must be checked against the installed version during implementation.

### 7. Contract and evaluation

The detailed response uses the card's fields; `reason`/`documentType`/`customer` are nullable where there is no classified result, and `customerOptions`, `observations` and `steps` are arrays. List contains only the card's item fields and pagination. Zod defines both runtime and generated OpenAPI contracts. For safety, constrain generated text lengths and array counts before persistence; the final bounds are implementation limits documented in the OpenAPI schema and tests. S2-26 should consume the same schema, including 201 `unreadable` and `failed` bodies.

Record an evaluation rubric before looking at model answers: one human-labeled type and customer outcome per document, with an explicit `ambiguous/needs-human` category. Report type accuracy, customer verification/appropriate abstention and estimated usage cost for each effort level, using anonymized document labels. Do not use the hidden prototype answer key or run the 18 real PDFs until the controller authorizes it. Recorded synthetic responses are automated regression evidence only.

## Risks / Trade-offs

- **Shared S2-14 dependency absent** → production composition rejects AI execution; fakes demonstrate the S2-13 contract, but the task remains incomplete until S2-14 implementation and integration tests exist.
- **PDF parser disagreement with Claude** → keep parser failures `unreadable`, test malformed/encrypted/scanned files, and do not send a file whose page count exceeds the limit or cannot be established.
- **10 MB PDF in Postgres and memory** → bound the stream and request, select bytes only on upload/download, and document database/backup impact in the ADR.
- **Provider error may contain document text** → wrap errors into fixed safe kinds with no original message/cause; inspect captured logs and Problem Details under failure tests.
- **Prompt injection or tool misuse** → allowlist tools, validate arguments, verify returned customer against local data, and keep business actions outside triage.
- **Cross-request cost overshoot** → S2-14 card accepts a small concurrent overshoot under its US$2 margin; do not add a second spend policy here.
- **Real PDFs contain personal data** → do not send them to Anthropic for tests until DistriLux/Antonio decide the transfer and retention conditions recorded in ADR-0010.

## Migration Plan

1. Add the table and indexes in a new migration; do not edit applied migrations. Generate the Prisma client and run an integration test against a fresh Postgres container.
2. Keep triage execution disabled in production composition until S2-14's recorder, tool and spend guards are integrated and tested. The new upload route returns 503 when the key or governance port is absent; read routes can serve only authorized stored records.
3. Update Zod, OpenAPI, `.env.example`, ADR, change summary and privacy inventory in the same change. Deploy migration before enabling upload. Roll back application code if needed while retaining the additive table; use a later corrective migration for schema changes, never rewrite the applied one.
4. Run synthetic regression tests and all required local gates; complete S2-14 integration before claiming the task is ready. Real-document evaluation is a separately recorded release condition dependent on controller approval.

## Open Questions

The controller's approval for real-PDF transfer and Anthropic retention, the future S2-14 owner/commit, and the 18-document human labels are external release/evaluation conditions. They do not change the specified API behavior or this branch's task breakdown; the task cannot be declared complete while the required integration and real evaluation remain pending.

## Antonio review follow-up (2026-12-01)

### Customer CNPJ provenance

The `searchCustomers` tool returns only a bounded `{code,companyName}` projection to the model, while the server retains the scoped `{code,companyName,cnpj}` rows for human options. A CNPJ response can select a customer only if a permitted `findCustomerByCnpj` call was observed during this analysis with that normalized CNPJ, and the final server-side lookup still finds exactly one permitted matching record. A name-only search never establishes this evidence. This limits the registry-to-model laundering path without claiming that a model can prove the contents of a scanned PDF cryptographically.

### One source of observable steps

Build the S2-26 `steps: [{kind,summary}]` from the same safe events delivered to S2-14: analysis start, each tool authorization decision, the server's final customer verification, and a terminal outcome. Do not add a query step when no query was attempted. All summaries are fixed server-authored Brazilian-Portuguese phrases; neither tool input/result nor PDF/model text enters a step. A failed or unreadable result can retain safe observed steps in the existing JSON result field while all business fields stay null. S2-14 may record its own audit steps from these events but must not supply an independent, contradictory narrative to the S2-13 response. The public shape remains unchanged for S2-26.

### Operational diagnostics and user copy

The app injects a narrow logger callback into the triage service. It records only a fixed failure code, the generated document UUID when available, and elapsed milliseconds, plus, for a failed analysis, its category, the HTTP status and the provider request ID; it never receives an exception object, filename, PDF, CNPJ, tool arguments/results, provider body or key. Storage write failure propagates as a safe server failure rather than returning a false 201. The model prompt requests Brazilian-Portuguese `reason`; server-authored steps and observations use Brazilian Portuguese. Fake responses only verify the request contract, not the actual model's language quality.

### Filename boundary

Normalize the supplied name to Unicode NFC, replace separators, quotes, control and formatting characters, and cap it at 200 Unicode code points without splitting a character. Keep safe accents in the stored/JSON name. On download, construct `Content-Disposition` from this safe value with an ASCII-only `filename` fallback and an RFC 5987 encoded `filename*`. Neither value contains CR/LF or an unescaped quote. No database migration or public JSON field changes are required.

### Capacity, recovery and model cost remain open

The Free-plan note in ADR-0005 is not a measurement of the project's current plan or usage. The 10,000,000-byte upload plus 90-day read deadline and delayed physical purge can fill a small Postgres plan; the 100 requests/minute per-IP middleware does not bound stored bytes. A1 needs an explicit human choice on global/per-person budget, admission before storage, cleanup/storage location, HTTP behavior and concurrency. A10 needs a human recovery threshold/operator for stranded `processing` rows, coordinated with A1. No such policy is introduced by this follow-up. The Claude adapter re-sends the first message's PDF block on each of its at most four turns; S2-14 can retry an entire invalid analysis once. Record a fake call count and theoretical byte amplification, keep prompt caching disabled, and defer any cache-price decision to Kaio/Antonio with S2-14.
