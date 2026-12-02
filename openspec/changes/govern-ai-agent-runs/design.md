## Context

See `proposal.md` and `specs/ai-agent-governance/spec.md`. S2-14 began at `develop` commit `474b52c` and now includes the published S2-13 PR #23 commit `9556a45` as a stacked dependency. The concrete governance adapter is composed with the S2-13 `AiRunGovernance`/`AiRunEvents` port. The S2-14 PR must remain dependent on PR #23 until it merges.

The backend uses Express 5, Prisma/Postgres, Zod, generated OpenAPI, role middleware, and dependency injection in `src/app`. `SyncRun` and `GET /api/v1/erp-sync/runs` provide a safe audit-list pattern, but AI executions have different steps, failures, and spending semantics. The migration must be additive, and nothing from a PDF or provider response may enter audit text or logs.

## Goals / Non-Goals

**Goals:** Maintain one safe audit record per attempted AI execution, enforce a per-purpose allowlist and a single structured-output retry, meter every reported model response, refuse at the spending threshold, and expose private administrator reads. Compose the published S2-13 triage flow with this adapter.

**Non-Goals:** Rework classification or document storage, run a model against real PDFs, implement future RN-19 actions, enforce an exact global reservation lock, add UI/metrics, or enable prompt caching.

## Decisions

### 1. Separate tables and an additive migration

Create `agent_runs` and `agent_run_steps` with the columns named in the DocuData card. Use UUID run IDs, a UUID `document_id` as a logical reference, fixed status/purpose/error codes, timestamp columns, non-negative integer token/cost columns, and a composite step position key or unique index. Index run order by `started_at DESC, id DESC`; index steps by run/position. The migration keeps `document_id` as a logical UUID rather than adding a cross-task foreign key; a later additive FK can be evaluated without rewriting this migration. Statuses distinguish `running`, `completed`, `failed`, and `refused`; a crash may leave `running` visible to ADMIN rather than falsely claiming completion.

Alternative rejected: extend `sync_runs`. That table is a sync/history contract (ADR-0006), with a different lifecycle and access purpose. Also reject modifying S2-13's unmerged migration.

### 2. Fail closed before calling the model

The app layer injects a governance adapter into the merged S2-13 port. `agent-run-recorder.ts` opens the row before `operation(events)` can use the model. If opening fails, the operation is not invoked. Every reported model response updates totals and cost on the same row, and every tool decision appends a safe step; failures close with a fixed `error_kind` and preserve reported usage. The current S2-13 event port has only `recordModelUsage` and `authorizeTool`, so the governance wrapper generates fixed reading/start and conclusion/end steps from its own lifecycle, with query steps from `authorizeTool`; it does not claim to capture arbitrary model-internal steps. A database failure after opening aborts further model calls and returns a safe error. A remaining `running` record is visible as unfinished, not silently repaired by the next user request.

Alternative rejected: write one audit row only after the model returns. That would lose refusals, crashes, and usage on partial failures. Also reject logging the original exception or provider response as an error summary.

### 3. Purpose-scoped tool admission and trusted summaries

`tool-guard.ts` receives the purpose and the set of tools declared by the caller; both the purpose policy and declaration must allow a name before invocation. The S2-13 `document-triage` purpose permits only `findCustomerByCnpj` and `searchCustomers`, with portfolio scoping still enforced by S2-13. For undeclared names, store only a fixed `unknown_tool` code and `allowed=false`; do not store the arbitrary requested name or arguments. The recorder generates step summaries from fixed server-owned phrases, enforces the documented 200 Unicode code point maximum in the Zod/database boundary, and never accepts document text as a step summary.

Alternative rejected: maintain a denylist of dangerous tools. A new tool would otherwise become allowed by omission. Also reject passing model-authored summaries into the database.

### 4. Exactly one format retry in the same run

The S2-13 service validates the final model result with Zod and throws `InvalidStructuredOutputError` for a format failure. The governance recorder owns the only retry controller: it may call the same operation one additional time in the same run, accumulating both calls' usage. It does not retry a refusal, timeout, unknown tool, database error, or an invalid tool argument. Preserve S2-13's SDK `maxRetries: 0`.

The S2-13 service and final JSON parsing boundary use the same safe typed error; invalid tool arguments keep their distinct non-retry error. Never infer error kind by parsing the exception message. The S2-13 `failed`/201 behavior remains for two invalid results; spending refusal remains `failed` document/503 with `refused/spend_limit` run, as Kaio decided.

Alternative rejected: retry any thrown error. It could duplicate model costs and hide storage, privacy, or authorization failures.

### 5. Integer cost accounting and admission

`spend-guard.ts` sums persisted `estimated_cost_micros` across all runs, including costs already posted to `running` runs, before each execution. At `spent >= limit`, it creates a refused run linked to the document (when present), with `spend_limit`, and throws a typed error mapped to 503 at the S2-13 boundary. Default settings are input 4,000,000, output 20,000,000 micros per million tokens, and limit 18,000,000 micros. Validate positive safe integers at startup. Compute with integer arithmetic (e.g., BigInt and upward rounding at the response boundary) to avoid underestimation/overflow; store totals in database-compatible integer fields after bounds checks. The exact 4,120/310 example yields 22,680 micros. A reported output count already includes model thinking according to the task card.

Do not use a global reservation lock. Two admissions may both pass just below the limit and slightly overspend; the US$2 gap to the workspace credit is the accepted margin. The PR must state that this is an estimate and a concurrency trade-off. Do not claim that the application enforces the provider's actual billing cap.

Alternative rejected: floating-point dollars or deducting only final successful calls. Both can silently undercount failed or partial work.

### 6. Cache stays disabled

The S2-13 adapter does not send a `cache_control` instruction. Keep it that way. The port includes cache creation/read token fields, which Anthropic documents separately from `input_tokens`. If either is unexpectedly nonzero, stop the run before any further model call, record those counts and a fixed `unsupported_cache_usage` failure, return no business result, and block later admissions until the unknown cost is reconciled. The cost for that run is explicitly unavailable rather than zero; administrator reads expose a `null` run estimate and both cache token counts. The database keeps any earlier known priced subtotal for the aggregate, which is marked `hasUnpricedUsage=true` instead of claiming completeness. This fail-closed response cannot undo the first provider call but prevents a second unpriced call. No cache price is inferred from ordinary input pricing. If future requirements enable caching, obtain a human decision and revise the pricing spec first.

Alternative rejected: silently ignore the cache fields or charge them the ordinary input price. Anthropic prices cache creation/read differently, so either choice could misstate cost.

### 7. Administrator API and contract

Use a new `src/modules/agent-runs/` read module. Compose it after authentication in `src/app/create-app.ts`, guarded by `requireRole("ADMIN")`. Follow ERP sync pagination: `page` defaults to 1, `pageSize` to 20 with max 100, stable `startedAt DESC, id DESC`, `total` count. List returns safe metadata plus `estimatedSpentMicros` and `spendLimitMicros`; detail returns one run and ordered steps with those totals. An exceptional unpriced run is flagged in the API and prevents a misleading aggregate claim. Unknown valid UUID returns 404; malformed ID/query returns 400. Validate request/serialized response with Zod, and generate OpenAPI from those same schemas.

Alternative rejected: reuse the ERP sync router or allow MANAGER access. The card expressly grants audit reads only to ADMIN.

### 8. Explicit switch for triage analysis

`AI_TRIAGE_ENABLED` accepts only `true` or `false` and defaults to `false`. The app composes the triage execution only with a provider key and the switch on; otherwise the upload keeps the S2-13 answer of 503 before storage. Configuring the key alone therefore never sends a PDF abroad while the ADR-0010 decisions are open. The read routes for runs do not depend on the switch.

Alternative rejected: a written rule not to set the key in production. It fails the day someone sets the key to test something. Also reject `z.coerce.boolean()`, which reads the string `false` as true.

## Risks / Trade-offs

- **Unmerged S2-13** → S2-14 is a stacked branch and PR. Merge PR #23 first, then retarget S2-14 to `develop` and verify the resulting diff.
- **Unknown cache usage** → stop and surface an unpriced failed run; do not proceed with another model request or claim a valid total until reconciled.
- **Concurrent admission overshoot** → test deterministically, document the US$2 margin and absence of strict reservation.
- **Database outage after model usage** → abort further calls and return a safe error; keep any written partial run visible for operator inspection.
- **AI data exposure** → fixed codes/server-generated step summaries, Zod length limits, safe Problem Details, no provider cause/log body. Test rows, logger output, and HTTP responses with hostile synthetic input.
- **Growing tables** → ordered indexes and pagination; retention policy is outside this task and may need a later decision.

## Migration Plan

1. After the OpenSpec passes Portão 1, add a new Prisma migration that creates only the two new tables and indexes. Do not edit applied migrations. Generate Prisma client and verify on a fresh Postgres container.
2. Deploy migration before enabling model execution. The stacked S2-14 branch composes the real adapter with the S2-13 analyzer; neither can reach `develop` independently through the stacked PR.
3. Run database/HTTP/container checks with synthetic PDFs and recorded model responses. Once S2-13 merges, retarget the S2-14 PR to `develop` and verify its diff and CI again.
4. Roll back application code while retaining the additive tables if required; repair schema via a new migration, never by rewriting the applied one. Do not transfer real PDFs to Anthropic before the controller's decision described in ADR-0010 from S2-13.
