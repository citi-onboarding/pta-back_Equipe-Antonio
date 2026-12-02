---
title: ADR-0016
status: accepted
date: 2026-12-01
owners: [Kaio Ruan da Silva Barros]
tags: [ai, audit, security, spending]
supersedes: null
superseded_by: null
---

# 0016: Audited AI runs gate model calls and tools

## Context

Document triage needs a durable record of each model execution, a fixed set of permitted read tools, and a spending limit. Provider responses can fail after consuming tokens, and an unexpected cache token count has no approved price. A record written only after a successful response would hide partial costs and denied actions. The published S2-13 triage branch defines an injected governance port; S2-14 composes it as a stacked dependency.

## Decision

Open a separate `agent_runs` row before a model operation begins, append ordered server-generated steps, and add each reported response's usage and integer-micro estimated cost to that row. Admit a new operation only while persisted known spending is below the configured limit. A refusal records `refused/spend_limit` without calling the model. Concurrent admissions are deliberately not reserved atomically; the US$2 difference between the application limit and workspace credit is the accepted margin, not a guaranteed provider billing cap.

Only tools declared for the execution and present in its purpose policy may run. A denied tool records a fixed safe code. One further model attempt is allowed only for invalid structured output. Provider, storage, tool, and cache failures do not receive that retry. Unexpected cache usage records its counts, marks the run's estimate unavailable to readers, and blocks later admissions until pricing is reconciled. Records and ADMIN responses contain metadata and bounded server-owned summaries, never document contents, tool arguments, raw provider responses, credentials, or exception messages.

The S2-14 branch connects the governance adapter to the S2-13 port. Its PR remains dependent on S2-13 PR #23 and must be retargeted to `develop` after that PR merges.

The triage runs only with the provider key and `AI_TRIAGE_ENABLED=true`. The switch accepts only lowercase `true` or `false`, defaults to `false`, and stays off in production until the ADR-0010 decisions are approved. With it off, an upload answers 503 before anything is stored, recorded or sent, and the read routes for runs keep working. A written rule not to set the key in production was rejected: it fails the day someone sets the key to test something.

## Consequences

### Positive

- Failed, refused, and unfinished runs remain visible to administrators, including usage already reported before failure.
- Tools, retry, and spending decisions have one auditable boundary and fixed error kinds.
- Additive tables isolate AI execution records from ERP synchronization history.

### Negative

- Two admissions near the limit can both proceed and exceed the configured estimate slightly. Operations must monitor actual provider charges separately.
- An unpriced cache response blocks subsequent AI admissions until a human pricing decision and reconciliation.
- A database outage after a provider call can leave a partial `running` record; callers receive a safe failure rather than an audited success.
- Integration test execution requires PostgreSQL; the stacked PR must pass its CI before review approval.

## Alternatives considered

### Record only completed executions

Rejected because refusals, partial usage, crashes, and denied tools would be missing or understated.

### Reuse synchronization records

Rejected because `sync_runs` has a distinct lifecycle, purpose, and contract (ADR-0006).

### Reserve budget with a global lock

Rejected for this delivery because the task explicitly accepts small concurrent overspend with a US$2 margin; a strict reservation service adds operational complexity.

### Price cached tokens as ordinary input

Rejected because cache creation and read tokens have distinct rates that have not been approved for this task.

## References

- `openspec/changes/govern-ai-agent-runs/`
- `docs/changes/govern-ai-agent-runs.md`
- `docs/adr/0006-synchronization-run-records.md`
- `tasks/S2-14/S2-14-task.md` in the workspace
