## Why

An AI document may contain hostile instructions, and model responses may be invalid or expensive. DistriLux needs an auditable record of every attempted agent execution and an enforceable tool and spending boundary before document triage can run in production.

## What Changes

- Record each admitted or refused agent execution and its safe steps, outcome, requesting user, duration, model usage, and estimated cost in new additive database tables.
- Restrict agent tools to an explicit allowlist for each purpose. Deny and record undeclared tools without running them.
- Validate structured model output and permit exactly one additional attempt after invalid output. Keep the retry in the same run and do not persist a business result after a second invalid response.
- Reserve budget before a run starts, in a serialized check against a US$18 default limit, stop a run that spends its reservation, and refuse an upload before storing the PDF when no reservation fits.
- Request prompt caching for the document and price cached tokens, with default prices taken from a table keyed by the configured model.
- Keep the category of every failure in the record and in the triage log.
- Limit triage uploads per user per hour.
- Add administrator-only list and detail APIs for runs, including total estimated spending, open reservation, and the configured limit.
- Analyze uploaded PDFs only when `AI_TRIAGE_ENABLED=true`, so that configuring the provider key alone never sends a PDF abroad while the ADR-0010 decisions are open.

No PDF classification, order/contract mutation, audit UI, F31 metrics, real-document evaluation, or new AI tool implementation is included.

## Capabilities

### New Capabilities

- `ai-agent-governance`: Auditable AI executions, purpose-scoped tool admission, structured-output retry, spending admission, and administrator run reading.

### Modified Capabilities

The change plugs into the S2-13 `document-triage` governance port, which is already in `develop`: it adds the pre-storage budget check, the pre-call hook, and the per-user upload limit to that flow.

## Impact

- API: `GET /api/v1/agent-runs` and `GET /api/v1/agent-runs/:id`, ADMIN only; exhausted triage budget yields 503 “Limite de uso da IA atingido” and the hourly upload limit yields 429. All requests and serialized responses use Zod and generated OpenAPI.
- Database: additive `agent_runs` and `agent_run_steps` tables; the document ID is a nullable logical reference without a foreign key, and the user ID has a foreign key that restricts deletion.
- Runtime: shared governance services under `src/shared/ai/`, new read module under `src/modules/agent-runs/`, composition under `src/app/`, and server-side environment settings for the switch, four prices, the limit, the reservation, and the per-user upload limit.
- Security and privacy: no PDF bytes, full document text, personal fields, tool arguments/results, credentials, or raw provider responses in audit steps or logs. No model call proceeds without an opened run. Tests use synthetic documents and recorded provider responses while the real-PDF transfer decision remains open with DistriLux/Antonio.
- Documentation: OpenSpec scenarios, migration/rollback notes, change summary, and an ADR if the cross-cutting spending/recording trade-offs require one.
