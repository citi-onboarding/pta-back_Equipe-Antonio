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

Document triage (S2-13, ADR-0015) sends PDFs to a paid model that may read hostile text. It needs a durable record of each execution, a fixed set of permitted read tools, and a spending limit that holds when several uploads arrive together. A provider response can consume tokens and still be useless, so a record written only on success would hide cost and denied actions. The application limit is US$18.00 against a US$20.00 workspace credit.

## Decision

### Record

A row in `agent_runs` is opened before the model operation, receives ordered server-written steps, and accumulates each response's four token counts and its cost in integer micro-dollars. The failure kinds are a closed list validated on write; the column has no CHECK, so a new kind needs no migration. A categorized analysis failure is stored as its own kind and passed on unchanged, so the triage log keeps category, HTTP status and request ID.

- `user_id` is required and references `users` with `ON DELETE RESTRICT`. A user who has used the analysis cannot be deleted. No route or script deletes users today; this is to be decided together with the removal of stored PDFs.
- `document_id` has no foreign key on purpose, and is null for a refusal made before a PDF was stored. The audit record must outlive the PDF, which is deleted after 90 days, or with its uploader (ADR-0015).

### Spending

Prices come from one table row chosen at start-up by the prefix of `AI_MODEL`, in micro-dollars per million tokens (input, output, five-minute cache write, cache read):

| Model               | Input     | Output     | Cache write | Cache read |
| ------------------- | --------- | ---------- | ----------- | ---------- |
| `claude-opus-5-5`   | 4,000,000 | 20,000,000 | 5,000,000   | 200,000    |
| `claude-sonnet-5-5` | 2,000,000 | 10,000,000 | 2,500,000   | 100,000    |

Source: https://platform.claude.com/docs/en/about-claude/pricing, checked on 2026-12-01 and 2026-12-02 (the page carries no update date). The four `AI_PRICE_*` variables have no default and override the row when set. A model outside the table without all four has no price: the analysis stays off and the log names only a code and the model. A response from another model is priced with the chosen row and reported as `AI_MODEL_PRICE_MISMATCH`. The PDF block is marked for prompt caching; a prefix below the provider's minimum is simply not cached.

A run is admitted in one short transaction under an advisory lock: the sum over all runs of the larger of cost and reservation, plus one reservation (`AI_RUN_RESERVE_MICROS`, US$1.00 by default, below the limit), must not exceed `AI_SPEND_LIMIT_MICROS` (US$18.00 by default). Otherwise a refused run is recorded and no call is made. Finishing releases the reservation, except when a response was received and its usage could not be priced or written: that run keeps holding the larger of its reservation and the cost known to the service, so a paid call does not leave the limit. A run left `running` by a crash keeps it, which is the safe side; ADMIN sees those rows and the open reservation.

No model call starts once the run's own cost, both attempts together, has reached its reservation. The check is made before a call and never after one, so an answer already paid for is not discarded. A run can therefore pass its reservation by at most one response, estimated at about US$0.80 for a 30-page PDF whose first call writes the cache; without this rule one upload could cost several dollars (two attempts of four calls). The excesses of runs open at the same time add up, and the hourly limit below does not bound how many runs a user has open: one user can have ten at once. Three large runs overshooting together would already pass the US$2.00 between the limit and the workspace credit, and past the credit the provider refuses calls and the analysis fails. How often that can happen is to be measured on the evaluation documents.

A request that the service abandons, on a timeout or a lost connection, reports no usage: nothing is counted for it, although the provider may bill it. None of this is a guaranteed cap on the provider's invoice.

The same sum, without the lock, is checked before a PDF is stored, so a spent budget leaves no copy of a document that will not be analyzed.

### Uploads per user

Each user may send `AI_TRIAGE_USER_LIMIT_PER_HOUR` uploads per hour (10 by default), in every environment. The upload is counted after its file is read and checked (bounded to 10 MB) and before anything is written: answering while a large file was still being sent reset the connection, and the client never received the 429. A file refused by those checks therefore does not count, and the general request limiter still bounds it. The counter lives in process memory, which is enough with one instance and starts over on restart.

### Tools and retry

Only tools declared for the execution and present in the purpose policy run. A denied step records the requested name reduced to `[A-Za-z0-9_-]` and 64 characters. The model writes that name while reading the document, so an empty result, or one with eight or more digits, such as a CNPJ, records `unknown_tool`.

One further model attempt is allowed only when the result is not the expected JSON. Truncated answers, refusals, exhausted tool turns, provider, tool, storage and budget failures are not repeated.

### Switch

The triage runs only with the provider key and `AI_TRIAGE_ENABLED=true`. The switch accepts only lowercase `true` or `false`, defaults to `false`, and stays off in production until the ADR-0010 decisions are approved. With it off, an upload answers 503 before anything is stored, recorded or sent, and the read routes for runs keep working.

Records and ADMIN responses contain metadata and bounded server-written summaries, never document contents, tool arguments, raw provider responses, credentials, or exception messages.

## Consequences

### Positive

- Failed, refused and unfinished runs stay visible to administrators, with the usage reported before the failure and the user who asked.
- Tools, retry and spending are decided at one auditable boundary, with fixed failure kinds.
- Simultaneous uploads cannot all pass the limit, and one upload cannot spend several dollars.

### Negative

- The configured limit can still be passed by one response per open run.
- A `running` row left by a crash, and a failed run with a usage that could not be counted, keep holding their amount; no route or script releases it.
- A request abandoned on a timeout or a lost connection is not counted, although the provider may bill it.
- A user with runs cannot be deleted.
- The requested name of a denied tool could still carry a word copied from the document.
- A database outage after a provider call can leave a partial `running` record; the caller receives a safe failure.

## Alternatives considered

### Record only completed executions

Rejected because refusals, partial usage, crashes and denied tools would be missing or understated.

### Reuse synchronization records

Rejected because `sync_runs` has a distinct lifecycle, purpose and contract (ADR-0006).

### No reservation, with a margin for concurrent admissions

Rejected. A running run counts as zero until its first response, so any number of simultaneous uploads pass.

### Fail on any cache token

Rejected. One cached response would block every later analysis with no way out short of editing the database.

### A default price in the environment schema

Rejected. It would always be set, so it would always beat the table and price a cheaper model as the expensive one.

### A written rule not to set the key in production

Rejected: it fails the day someone sets the key to test something.

## References

- `openspec/changes/govern-ai-agent-runs/`
- `docs/changes/govern-ai-agent-runs.md`
- `docs/adr/0006-synchronization-run-records.md`
- `docs/adr/0010-international-data-transfer-record.md`
- `docs/adr/0015-claude-pdf-triage-and-retention.md`
- `tasks/S2-14/S2-14-task.md` in the workspace
