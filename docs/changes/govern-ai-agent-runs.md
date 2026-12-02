---
change_id: govern-ai-agent-runs
date: 2026-12-01
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [ai, audit, security, spending]
related_adrs: [ADR-0016]
openspec_change: openspec/changes/govern-ai-agent-runs/
---

# Govern AI agent runs

## Objective

Make AI execution attempts auditable, constrain tool use and estimated spending, and give administrators a safe history of runs. The integration is stacked on the published S2-13 branch and PR #23.

## Change made

- Added an additive Prisma migration for `agent_runs` and ordered `agent_run_steps`, generated the Prisma client, and added a database repository for run opening, steps, usage, completion, spending, and reads.
- Added a governance wrapper with purpose-scoped tool decisions, fixed step summaries, one typed invalid-output retry, integer-micro cost calculation, and fail-closed behavior for unavailable recording and unpriced cache usage.
- Added positive safe-integer price and limit configuration, ADMIN list/detail routes, shared Zod request/response schemas, and generated OpenAPI paths.
- Composed the real governance adapter into document triage when an Anthropic key is configured and `AI_TRIAGE_ENABLED=true`. A caller-supplied adapter remains available for isolated tests.
- Aligned the typed spend-limit error with S2-13's 503 mapping and used one typed structured-output retry controller in the recorder.

## Resulting behavior

- ADMIN can list paginated run metadata and read ordered steps with known spending, the configured limit, and a flag for unpriced usage; other roles receive 403 and anonymous callers receive 401.
- An admitted execution opens its run before its operation, records fixed reading, tool-decision, and conclusion steps, and adds each reported response's token usage and estimated cost.
- A denied tool, invalid output after one retry, storage failure, or unexpected cache usage ends the run without claiming a business result. Unexpected cache counts remain visible and later admissions are blocked.
- At or above the spending limit, governance records a refused run without invoking the model; the triage upload marks the stored PDF failed and returns 503 with the agreed Portuguese message.
- While `AI_TRIAGE_ENABLED` is absent or `false`, every upload answers 503 before a PDF is stored, a run is recorded or the model is called, even with the key configured.

## Impact

- **API/OpenAPI:** Adds `GET /api/v1/agent-runs` and `GET /api/v1/agent-runs/:id` for ADMIN, including cache token counts and spending metadata. Existing routes are unchanged.
- **Database:** Adds two tables and an enum. Deploy migrations before enabling model operations; rollback the application while retaining the additive tables, and use a new migration for any later schema reversal.
- **Configuration:** Adds `AI_PRICE_INPUT_PER_MTOK_MICROS`, `AI_PRICE_OUTPUT_PER_MTOK_MICROS`, and `AI_SPEND_LIMIT_MICROS` with positive safe defaults, and `AI_TRIAGE_ENABLED`, off by default.
- **Security/privacy:** Execution records use bounded server-generated summaries and fixed codes. No real PDF or provider key was used in automated tests.
- **Operations:** Concurrent admissions may slightly exceed the estimated limit. Unknown cache pricing blocks further admissions. PR #23 must merge before this stacked PR can target `develop`.

## Validations executed

The standalone foundation was validated on Windows with Node 22.23.2 using direct package entry points; the container smoke ran `pnpm v12.5.1` inside Docker at that time. After stacking on S2-13, the updated local gates passed. The current Docker daemon is unavailable. GitHub's Integration workflow ran the new PostgreSQL/HTTP assertions successfully; the production container smoke has not been repeated after composition.

- `node node_modules/prettier/bin/prettier.cjs --check .`: `All matched files use Prettier code style!`
- `node node_modules/typescript/bin/tsc --noEmit --pretty false`: passed with exit code 0.
- `node node_modules/eslint/bin/eslint.js .`: passed with exit code 0.
- `node node_modules/vitest/vitest.mjs run --coverage --exclude '**/*.integration.test.ts'`: 34 files, 504 tests passed after the final governance and test-coverage fixes; statement coverage 92.79% (branches 89.41%, functions 90.59%, lines 93.62%).
- `node node_modules/vitest/vitest.mjs run tests/architecture`: 1 file, 3 tests passed.
- `node node_modules/@fission-ai/openspec/bin/openspec.js validate --all --strict --no-interactive`: `Totals: 8 passed, 0 failed (8 items)` including `change/govern-ai-agent-runs`.
- `node --import tsx scripts/check-openapi.ts`: passed with exit code 0.
- `node scripts/check-agent-skills.mjs`: passed (`7 skills citi-*`, `6 skills openspec-*`).
- `node node_modules/typescript/bin/tsc -p tsconfig.build.json`: passed with exit code 0.
- `node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts`: 14 files, 224 tests passed against migrated PostgreSQL containers.
- `node scripts/test-container.mjs`: built runtime and migration images using `pnpm v12.5.1`, applied all 15 migrations including `20261201010000_add_agent_runs`, and printed `Production container smoke test passed.`
- After S2-13 integration, Prettier, TypeScript typecheck and build, ESLint, OpenAPI, skills, strict OpenSpec (9 items), architecture (3 tests), and unit coverage passed locally. Coverage: 39 files, 564 tests; 92.15% statements, 88.52% branches, 90.19% functions, 93.38% lines.
- Added real HTTP/PostgreSQL integration assertions for a successful run, one format retry, two invalid results, spend refusal, denied tool, and missing key. GitHub Integration run `46708421311` passed: 16 files, 231 tests.

## Related artifacts

- Proposal: `openspec/changes/govern-ai-agent-runs/proposal.md`
- Specification: `openspec/changes/govern-ai-agent-runs/specs/ai-agent-governance/spec.md`
- Design: `openspec/changes/govern-ai-agent-runs/design.md`
- Tasks: `openspec/changes/govern-ai-agent-runs/tasks.md`
- ADR: `docs/adr/0016-ai-run-governance-boundary.md`

## Usage

Configure the optional AI price and spending-limit environment variables before starting the API. With `ANTHROPIC_API_KEY` and `AI_TRIAGE_ENABLED=true`, the triage route uses the concrete governance adapter; keep the switch off in production until the ADR-0010 decisions are approved. ADMIN can inspect the two read routes with a valid session.

## Implementation notes

The branch started from `origin/develop` at `474b52c` and includes S2-13's published `9556a45` head. Draft PR #24 is stacked on S2-13 PR #23. Local PostgreSQL integration could not run after this composition because the Docker daemon is unavailable; GitHub Integration run `46708421311` passed. The production container smoke, Gate 2 conference, and Antonio's approval remain pending.
