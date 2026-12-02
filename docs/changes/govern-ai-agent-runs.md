---
change_id: govern-ai-agent-runs
date: 2026-12-02
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [ai, audit, security, spending]
related_adrs: [ADR-0016]
openspec_change: openspec/changes/govern-ai-agent-runs/
---

# Govern AI agent runs

## Objective

Make AI execution attempts auditable, constrain tool use and estimated spending, and give administrators a safe history of runs. It plugs into the S2-13 document triage, already in `develop`.

## Change made

- An additive Prisma migration for `agent_runs` (with the requesting user and the open reservation) and ordered `agent_run_steps`, and a repository for admission, steps, usage, completion, spending and reads.
- A governance wrapper with purpose-scoped tool decisions, fixed step summaries, one retry for invalid output only, and integer-micro costs from four prices chosen by the configured model.
- A budget reserved per run under an advisory lock, a cut-off before each model call, and a check before the PDF is stored.
- An hourly upload limit per user, prompt caching on the PDF block, and the `AI_TRIAGE_ENABLED` switch.
- ADMIN list and detail routes with shared Zod schemas and generated OpenAPI paths.
- The manual provider smoke prices its calls like the service.

## Resulting behavior

- ADMIN can list paginated run metadata and read ordered steps, with the requesting user, the spending, the open reservation and the limit. Other roles receive 403 and anonymous callers 401.
- When one more reservation does not fit, the upload answers 503 "Limite de uso da IA atingido" before the PDF is stored, and a refused run without a document is recorded.
- A run that reaches its reservation makes no further call and ends as `run_budget_exceeded`.
- A run whose received response could not be priced or written keeps holding the larger of its reservation and its known cost.
- Each failed run records its category, and the triage log keeps it. A denied tool records the requested name, reduced to a safe form.
- The stored triage steps come only from the attempt that ended the run.
- A user's upload beyond the hourly limit answers 429 "Limite de envios por hora atingido." before anything is written.
- While `AI_TRIAGE_ENABLED` is absent or `false`, every upload answers 503 before a PDF is stored, a run is recorded or the model is called, even with the key configured.

## Impact

- **API/OpenAPI:** adds `GET /api/v1/agent-runs` and `GET /api/v1/agent-runs/:id` for ADMIN, and a 429 on `POST /api/v1/document-triage`.
- **Database:** two tables and an enum in `20261201010000_add_agent_runs`, not yet applied to any shared database. Apply it before enabling model operations; roll back the application keeping the additive tables, and use a new migration for any later schema change. A user with runs cannot be deleted.
- **Configuration:** `AI_SPEND_LIMIT_MICROS` (18,000,000), `AI_RUN_RESERVE_MICROS` (1,000,000, below the limit), `AI_TRIAGE_USER_LIMIT_PER_HOUR` (10), `AI_TRIAGE_ENABLED` (`false`), and four optional `AI_PRICE_*_PER_MTOK_MICROS` that override the model's price table. A model outside the table needs all four.
- **Security/privacy:** execution records hold bounded server-written summaries and fixed codes. No real PDF or provider key was used in automated tests.
- **Operations:** each open run can pass the limit by at most one response, and a request abandoned on a timeout is not counted (ADR-0016). A held amount of a crashed or unrecorded run has no route to release it. The upload counter lives in process memory.

## Validations executed

Run locally on 2026-12-02, Windows with Node 24.12.0, pnpm 12.5.1 and Docker 29.4.0, after the review corrections and the independent review:

- `pnpm format:check`: all files use Prettier code style.
- `pnpm verify`: passed; 49 test files, 870 tests; architecture 3 tests; strict OpenSpec 12 passed, 0 failed.
- `pnpm test:coverage`: 49 files, 870 tests; 93.17% statements, 90.58% branches, 90.71% functions, 94.15% lines.
- `pnpm test:integration`: 22 files, 393 tests against migrated PostgreSQL containers.
- `pnpm build`: passed.
- `pnpm test:container`: 17 migrations applied; `Production container smoke test passed.`
- `pnpm triage:smoke`, before the independent review (the analyzer and the smoke did not change since), with a real key and a synthetic PDF, run by Antonio on 2026-12-02 (`claude-opus-5-5`, effort `medium`): `PASS`. First call: stop `tool_use`, 190 input, 135 output, 4,450 cache write tokens; second call: stop `end_turn`, 379 input, 145 output, 4,450 cache read tokens; `findCustomerByCnpj` ran and the synthetic CNPJ came back; estimated cost US$ 0.0310.

## Related artifacts

- Proposal: `openspec/changes/govern-ai-agent-runs/proposal.md`
- Specification: `openspec/changes/govern-ai-agent-runs/specs/ai-agent-governance/spec.md`
- Design: `openspec/changes/govern-ai-agent-runs/design.md`
- Tasks: `openspec/changes/govern-ai-agent-runs/tasks.md`
- ADR: `docs/adr/0016-ai-run-governance-boundary.md`

## Usage

With `ANTHROPIC_API_KEY` and `AI_TRIAGE_ENABLED=true`, the triage upload runs under this governance; keep the switch off in production until the ADR-0010 decisions are approved. ADMIN reads the history on the two routes with a valid session. `pnpm triage:smoke` makes one real call with a synthetic PDF and needs only the key in the terminal.

## Implementation notes

The review corrections of 2026-12-02 were made on top of `develop` after S2-13 merged, followed by an independent review of the whole difference. Antonio's review and the merge are pending.
