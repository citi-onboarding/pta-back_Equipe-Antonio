## Context

See `proposal.md` and `specs/ai-agent-governance/spec.md`. S2-14 was developed stacked on the S2-13 branch. S2-13 merged into `develop` on 2026-12-02 (squash `fd4d144`), the S2-14 commits were replayed on top of it, and the S2-14 pull request now targets `develop`. The concrete governance adapter is composed with the S2-13 `AiRunGovernance`/`AiRunEvents` port.

The backend uses Express 5, Prisma/Postgres, Zod, generated OpenAPI, role middleware, and dependency injection in `src/app`. `SyncRun` and `GET /api/v1/erp-sync/runs` provide a safe audit-list pattern, but AI executions have different steps, failures, and spending semantics. Nothing from a PDF or provider response may enter audit text or logs.

## Goals / Non-Goals

**Goals:** Maintain one safe audit record per attempted AI execution, enforce a per-purpose allowlist and a single structured-output retry, meter every reported model response including cached tokens, reserve budget before a run starts, limit uploads per user, and expose private administrator reads. Compose the published S2-13 triage flow with this adapter.

**Non-Goals:** Rework classification or document storage, run a model against real PDFs, implement future RN-19 actions, add UI/metrics, or enforce the provider's own billing cap.

## Decisions

### 1. Separate tables and an additive migration

Create `agent_runs` and `agent_run_steps` with the columns named in the DocuData card, plus the requesting user and the open reservation. Use UUID run IDs, a nullable UUID `document_id` as a logical reference, fixed status/purpose/error codes, timestamp columns, non-negative integer token/cost columns, and a composite step position key or unique index. Index run order by `started_at DESC, id DESC`; index steps by run/position. `document_id` has no foreign key on purpose: the audit record must survive the deletion of the PDF after 90 days. `user_id` is required and has a foreign key to `users` with `ON DELETE RESTRICT`, so a user who ran the AI cannot be removed. Statuses distinguish `running`, `completed`, `failed`, and `refused`; a crash may leave `running` visible to ADMIN rather than falsely claiming completion.

Alternative rejected: extend `sync_runs`. That table is a sync/history contract (ADR-0006), with a different lifecycle and access purpose. Also reject modifying S2-13's unmerged migration.

### 2. Fail closed before calling the model

The app layer injects a governance adapter into the merged S2-13 port. `agent-run-recorder.ts` opens the row before `operation(events)` can use the model. If opening fails, the operation is not invoked. Every reported model response updates totals and cost on the same row, and every tool decision appends a safe step; failures close with a fixed `error_kind` and preserve reported usage. The current S2-13 event port has only `recordModelUsage` and `authorizeTool`, so the governance wrapper generates fixed reading/start and conclusion/end steps from its own lifecycle, with query steps from `authorizeTool`; it does not claim to capture arbitrary model-internal steps. A database failure after opening aborts further model calls and returns a safe error. A remaining `running` record is visible as unfinished, not silently repaired by the next user request.

Alternative rejected: write one audit row only after the model returns. That would lose refusals, crashes, and usage on partial failures. Also reject logging the original exception or provider response as an error summary.

### 3. Purpose-scoped tool admission and trusted summaries

`tool-guard.ts` receives the purpose and the set of tools declared by the caller; both the purpose policy and declaration must allow a name before invocation. The S2-13 `document-triage` purpose permits only `findCustomerByCnpj` and `searchCustomers`, with portfolio scoping still enforced by S2-13. A denied step records `allowed=false` and the requested name reduced to `[A-Za-z0-9_-]` and 64 characters, so the administrator can see what was asked. A name with nothing left, or with eight or more digits (a document number a hostile PDF could smuggle in), is recorded as `unknown_tool`. Arguments are never stored. The recorder generates step summaries from fixed server-owned phrases, enforces the documented 200 Unicode code point maximum in the Zod/database boundary, and never accepts document text as a step summary.

Alternative rejected: maintain a denylist of dangerous tools. A new tool would otherwise become allowed by omission. Also reject passing model-authored summaries into the database.

### 4. Exactly one format retry in the same run

The S2-13 service validates the final model result with Zod and throws `InvalidStructuredOutputError` for a format failure. The governance recorder owns the only retry controller: it may call the same operation one additional time in the same run, accumulating both calls' usage. It does not retry a refusal, timeout, truncated response, exhausted tool turns, unexpected stop reason, unknown tool, tool failure, spent run budget, database error, or an invalid tool argument. The triage service clears its per-attempt state, steps included, inside the operation. Preserve S2-13's SDK `maxRetries: 0`.

The S2-13 service and final JSON parsing boundary use the same safe typed error; invalid tool arguments keep their distinct non-retry error. Never infer error kind by parsing the exception message. The S2-13 `failed`/201 behavior remains for two invalid results.

Alternative rejected: retry any thrown error. It could duplicate model costs and hide storage, privacy, or authorization failures.

### 5. Integer cost accounting, reservation, and admission

Four prices (input, output, cache write, cache read, in micro-dollars per million tokens) are applied with BigInt arithmetic and rounded up. The default limit is 18,000,000 micros and the default reservation 1,000,000 micros; both are positive safe integers and the reservation must be below the limit.

Opening a run happens in one short interactive transaction that first takes `pg_advisory_xact_lock` with a literal number used by nothing else, sums `GREATEST(cost, reserved)` over all runs, and inserts either a `refused` row (when that sum plus one reservation exceeds the limit) or a `running` row holding the reservation. The lock serializes only this admission, never the model call. `finish` sets the reservation to zero, except when a response was received and its usage could not be priced or written: the run then keeps holding the larger of its reservation and the cost known to the service. A run left `running` by a crash keeps its reservation. Both are the safe side and visible to ADMIN.

The analyzer calls `events.beforeModelCall()` immediately before each request. The recorder throws `RunBudgetExceededError` when the run's accumulated cost has already reached the reservation, ending it as `run_budget_exceeded` with no new request and no retry. A response already paid for is never discarded, so one run can exceed its reservation by at most one response; the ADR states this bound and its numbers.

Alternative rejected: no reservation and a US$2 margin for concurrent admissions. A running run counts as zero until its first response, so any number of simultaneous uploads pass, and one run can cost several dollars. Also rejected: floating-point dollars, or deducting only successful calls.

### 6. Prompt caching on the document, priced

The document block carries `cache_control: { type: "ephemeral" }`, so from the second turn of the tool loop the PDF is read from the cache at a fraction of the input price. Cache creation and cache read tokens have their own prices; there is no unpriced usage and nothing that blocks later runs. A prefix below the provider's minimum is simply not cached.

Alternative rejected: keep caching off and fail on any cache token. One response with cache tokens would block every later analysis with no way out short of editing the database.

### 7. Administrator API and contract

Use a new `src/modules/agent-runs/` read module. Compose it after authentication in `src/app/create-app.ts`, guarded by `requireRole("ADMIN")`. Follow ERP sync pagination: `page` defaults to 1, `pageSize` to 20 with max 100, stable `startedAt DESC, id DESC`, `total` count. List returns safe metadata (including the requesting user ID, nullable document ID, cache token counts, and each run's open reservation) plus `estimatedSpentMicros`, `reservedMicros`, and `spendLimitMicros`; detail returns one run and ordered steps with those totals. `reservedMicros` in the totals is the held amount not yet covered by cost, so spending plus reservation is exactly what admission compares with the limit. Unknown valid UUID returns 404; malformed ID/query returns 400. Validate request/serialized response with Zod, and generate OpenAPI from those same schemas.

Alternative rejected: reuse the ERP sync router or allow MANAGER access. The card expressly grants audit reads only to ADMIN.

### 8. Explicit switch for triage analysis

`AI_TRIAGE_ENABLED` accepts only `true` or `false` and defaults to `false`. The app composes the triage execution only with a provider key and the switch on; otherwise the upload keeps the S2-13 answer of 503 before storage. Configuring the key alone therefore never sends a PDF abroad while the ADR-0010 decisions are open. The read routes for runs do not depend on the switch.

Alternative rejected: a written rule not to set the key in production. It fails the day someone sets the key to test something. Also reject `z.coerce.boolean()`, which reads the string `false` as true.

### 9. Price table chosen by the configured model

The app picks one price row once, by the prefix of `AI_MODEL` (so a dated name matches). The four `AI_PRICE_*` variables have no default in the environment schema and, when set, override the row. A model outside the table without all four leaves the analysis off and logs a code and the model name. A response from another model is logged as `AI_MODEL_PRICE_MISMATCH` and priced with the chosen row.

Alternative rejected: one default price in the environment schema. It is always set, so it would always beat the table and price a cheaper model as the expensive one.

### 10. Failure categories

A `ClaudeAnalysisError` ends the run with its kind and is rethrown as it is, so the triage service keeps logging category, status, and request ID. A failed customer lookup becomes `tool_failed`, without cause or message. `InvalidStructuredOutputError` is reserved for a result that is not JSON or does not match the schema. The column has no CHECK; Zod validates the closed list on write, so a new category needs no migration.

### 11. Check before storing, and a per-user limit

Before storing a PDF, the service asks the governance `assertCanStart`: the same sum without the lock. A refusal is recorded without a document and answered 503, so nothing personal is kept for an analysis that cannot happen. The serialized check at opening stays. The app also builds an hourly per-user limiter with the library it already uses and injects it into the upload route, after the role check and the reading of the file (bounded to 10 MB) and before any write; it is on in every environment. Answering before the body is read reset the connection of a client still sending a large file, so the 429 never arrived; the cost is that a file refused by the upload checks does not count, and the general limiter still bounds those. Its counter lives in process memory, which is enough with one instance.

## Risks / Trade-offs

- **One response beyond the reservation** → bounded to one response per run. The excesses of simultaneous runs add up and the hourly limit does not bound open runs, so a few large ones can pass the US$2 gap to the workspace credit; the provider then refuses calls. Measure on the evaluation documents.
- **Request abandoned on a timeout or a lost connection** → no usage is reported and nothing is counted, although it may be billed.
- **Run left running by a crash, or finished with an uncounted usage** → its amount stays counted until someone fixes the row; visible to ADMIN.
- **User with runs cannot be deleted** → accepted; nothing deletes users today. Decide together with the PDF retention work.
- **Requested tool name is written by the model** → reduced charset, 64 characters, and digit-heavy names replaced; a name could still carry a word taken from the document.
- **Per-user counter resets on restart** → accepted with a single instance.
- **Database outage after model usage** → abort further calls and return a safe error; keep any written partial run visible for operator inspection.
- **AI data exposure** → fixed codes/server-generated step summaries, Zod length limits, safe Problem Details, no provider cause/log body.
- **Growing tables** → ordered indexes and pagination; retention policy is outside this task and may need a later decision.

## Migration Plan

1. The migration `20261201010000_add_agent_runs` creates only the two new tables and their indexes. It has not been applied to any shared database, so the review corrections edit it in place instead of adding another one. Never edit it once applied.
2. Deploy the migration before enabling model execution. Keep `AI_TRIAGE_ENABLED` absent or `false` in production until the ADR-0010 decisions are approved.
3. Run database/HTTP/container checks with synthetic PDFs and recorded model responses, then one manual smoke with a synthetic PDF against the real provider.
4. Roll back application code while retaining the additive tables if required; repair schema via a new migration. Do not transfer real PDFs to Anthropic before the controller's decision described in ADR-0010.
