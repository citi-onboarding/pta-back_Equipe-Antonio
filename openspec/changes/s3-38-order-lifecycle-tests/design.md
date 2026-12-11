## Context

See `proposal.md`. Existing module tests cover individual transitions, while `src/app/orders-access.integration.test.ts` stops at a seller draft or uses an injected session or sender for later actions. The task requires the HTTP application, migrated PostgreSQL, actual login, and a fake external ERP.

## Goals / Non-Goals

**Goals:** Prove the cross-route lifecycle and its safety invariants through public HTTP routes; preserve existing test fixtures and behavior; document failing findings with precise assertions.

**Non-Goals:** Change production order or authentication behavior, add routes, change OpenAPI, access a real ERP, or fix findings in the test branch.

## Decisions

1. Create users with `hashPassword`, sign them in through `/api/v1/auth/login`, and use returned bearer tokens. A database-inserted session is suitable for unrelated tests but does not satisfy this task's reviewer criterion.
2. Use `startMigratedPostgres()` and `createApp()` with an injected fake fetch transport for the ERP. This preserves the real application composition and makes POST count and request content observable without contacting the ERP.
3. Keep the production specs unchanged with `skip_specs: true`. A1 (more than three pages), A3 (manual retry must respect a longer ERP `Retry-After`) and A4 (equivalent credit-block responses for two simultaneous submissions) contradict current specs or implementation; Kaio chose their desired outcomes on 10 December 2026, so each fix branch must update its capability spec before production edits. A2 is an implementation defect against the existing approval rule.
4. Represent each genuine defect as `it.fails` with its finding ID. A later fix branch removes that marker only after its Red assertion is observed and the production change passes.

## Risks / Trade-offs

- Concurrent HTTP results can arrive in either order → Assert the unordered result statuses and the durable state/history and exact ERP POST count.
- A fake ERP that does not model pages or headers can hide the defect → Include valid metadata for each title page and assert the observed calls.
- A test-only OpenSpec change does not update the conflicting contract → Carry A1, A3 and A4 into their separate fix branch specs before editing production code.
- Local Docker or memory limits may block integration execution → Record the exact failure and rely on CI only after a human opens a PR; never claim unrun tests passed.

## Migration Plan

No migration or rollout. Revert the test commit to remove this test-only change. The finding fixes have their own rollout and rollback notes.
