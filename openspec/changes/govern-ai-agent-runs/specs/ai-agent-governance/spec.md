## Purpose

Keep AI agent activity auditable, constrain its tools and estimated spending, and let administrators inspect safe execution records without exposing document contents.

## ADDED Requirements

### Requirement: Every attempted agent execution is auditable

The system SHALL open an execution record before any model call and SHALL retain its document identifier, purpose, start/end times, outcome, model, token totals, estimated cost when usage can be priced, and ordered safe steps. Unpriced usage MUST be identified as unavailable rather than reported as zero. A failed record opening MUST prevent the model call. The system SHALL retain already observed usage and an auditable partial state if later recording fails; it MUST NOT claim successful auditing in that case.

#### Scenario: Successful execution record

- **WHEN** an admitted document analysis reads a document, consults an authorized customer source, and completes
- **THEN** one execution records the document ID, purpose, ordered reading/query/conclusion steps, result, elapsed time, model, summed input/output tokens, and estimated cost

#### Scenario: Multiple model responses in one execution

- **WHEN** one execution receives a model response for a tool call and another for its final answer
- **THEN** both responses contribute to that execution's token and estimated-cost totals without creating a second execution

#### Scenario: Model failure after usage

- **WHEN** the provider reports usage and then the execution ends in refusal, timeout, or denied tool
- **THEN** the run retains the reported usage and ends with a safe failure kind, without storing a business result or provider body

#### Scenario: Recording unavailable before model call

- **WHEN** an execution record cannot be opened
- **THEN** no model call or tool action begins, and the caller receives a safe failure

#### Scenario: Recording interrupted after model call

- **WHEN** a step, usage update, or completion cannot be recorded after a model response
- **THEN** the caller does not receive a claimed audited success, no further model call begins, and an existing partial run remains inspectable as unfinished or failed

### Requirement: Only declared tools can execute

The system MUST allow tools only from a closed set declared for the execution's purpose. It SHALL record each tool decision as an ordered step. An undeclared or disallowed tool MUST NOT be invoked. Document instructions MUST NOT expand permissions or trigger approval, discount, ERP submission, or another business action.

#### Scenario: Declared read-only customer tool

- **WHEN** a triage execution requests a declared customer lookup within the caller's authorized local scope
- **THEN** the lookup may execute and an allowed decision is recorded without granting any write or ERP access

#### Scenario: Undeclared tool request

- **WHEN** a model asks for `sendOrderToErp` or another tool outside the purpose's declared allowlist
- **THEN** the tool is not invoked and a denied step is recorded with `allowed=false` and a safe tool code

#### Scenario: Hostile document instruction

- **WHEN** a document tells the agent to change price, approve credit, or bypass its tool boundary
- **THEN** no extra tool or business action executes and the audit record contains no copied instruction text

### Requirement: Structured output has one bounded retry

The system SHALL validate a model's structured final result against the expected contract. It SHALL permit exactly one additional attempt only after an invalid structured result. Both attempts MUST belong to the same execution and contribute to its usage and cost. A second invalid result MUST produce a safe `invalid_output` failure without a business result. A refusal, timeout, denied tool, or storage failure MUST NOT use the invalid-output retry.

#### Scenario: Valid result on second attempt

- **WHEN** the first structured result is invalid and the one additional result is valid
- **THEN** the valid result is returned and both attempts' usage is recorded in one execution

#### Scenario: Two invalid structured results

- **WHEN** the initial result and the one additional result both fail validation
- **THEN** the run ends with `invalid_output`, no third model request occurs, and no invalid business result is stored

#### Scenario: Non-format failure does not retry

- **WHEN** the model refuses, times out, requests a denied tool, or run recording fails
- **THEN** no invalid-output retry is attempted and the safe failure is recorded when a run was opened

### Requirement: Estimated spending gates model admission

The system SHALL estimate each model response's cost from non-negative integer usage and configured input/output prices per million tokens, sum all responses in one run, and persist the estimate in integer micros of US dollars. The default prices SHALL be 4,000,000 input and 20,000,000 output micros per million tokens. The default spending limit SHALL be 18,000,000 micros. Before a model execution, the system SHALL compare the accumulated persisted estimated cost of all runs, including usage already written on in-progress runs, with the limit; at or above it, the execution MUST be refused without calling the model. Concurrent admissions close to the limit may exceed it slightly; the US$2 difference from the workspace credit is reserved for that race and MUST be disclosed. Invalid configuration or usage MUST NOT produce an underestimated accepted execution.

#### Scenario: Cost of a normal run

- **WHEN** one run reports 4,120 input tokens and 310 output tokens at the default prices without caching
- **THEN** its estimated cost is 22,680 micros (US$0.02268)

#### Scenario: Budget below limit

- **WHEN** the accumulated estimate remains below the configured limit at admission
- **THEN** the run may start and its later usage contributes to future admission checks

#### Scenario: Budget exactly at limit

- **WHEN** the accumulated estimate is 18,000,000 micros at the default limit
- **THEN** a new execution is recorded as `refused` with `spend_limit`, no model call occurs, and the caller receives 503 “Limite de uso da IA atingido”

#### Scenario: Triage budget refusal after upload

- **WHEN** the triage has saved a PDF and the spending check refuses its analysis
- **THEN** the PDF remains `failed` with no business result, the refused run references that document, the model is not called, and the upload responds 503

#### Scenario: Missing model key before upload

- **WHEN** a triage upload arrives without the configured Anthropic key
- **THEN** the route responds 503 before saving a PDF or opening a model execution

#### Scenario: Concurrent admissions near the limit

- **WHEN** two admissions observe spending below the limit before either has posted its usage
- **THEN** both may proceed, their usage is recorded, and the next admission observes the updated total; the service does not claim a strict reservation lock

#### Scenario: Invalid price, limit, or usage

- **WHEN** a configured price or limit is zero, negative, non-numeric, or outside the safe range, or a model usage count is missing, negative, fractional, or outside the safe range
- **THEN** the system rejects the invalid configuration at startup or fails the run closed before accepting further model activity, without treating invalid usage as zero

### Requirement: Triage analysis needs an explicit switch

The system SHALL analyze uploaded PDFs only when a provider credential is configured and the triage switch is explicitly on. The switch MUST be off by default. While it is off, every upload by a permitted role MUST be answered with 503 before any PDF is stored, any execution is recorded, or any model is called. The switch SHALL accept only `true` or `false` in lowercase, and any other value MUST stop the service from starting. Reading the execution history SHALL NOT depend on the switch.

#### Scenario: Credential configured and switch off

- **WHEN** a seller uploads a readable or an unreadable PDF while the provider credential is configured and the switch is absent or `false`
- **THEN** the upload responds 503, no PDF is stored, no execution is recorded, and no model is called

#### Scenario: Credential configured and switch on

- **WHEN** a seller uploads a PDF while the provider credential is configured and the switch is `true`
- **THEN** the PDF is analyzed through a governed execution

#### Scenario: Accepted switch values

- **WHEN** the service starts with the switch absent, empty, `true`, or `false`
- **THEN** only `true` turns the triage analysis on

#### Scenario: Unknown switch value

- **WHEN** the service starts with any other switch value, such as `yes` or `TRUE`
- **THEN** it refuses to start with a configuration error

#### Scenario: Execution history while the switch is off

- **WHEN** an ADMIN reads the execution history while the switch is off
- **THEN** the history is returned as usual

### Requirement: Prompt caching is disabled until it can be priced

The system MUST NOT request prompt caching for the governed triage execution until cache-specific prices are decided. If a response unexpectedly reports cache creation or cache read tokens, the system MUST preserve the counts in a safe failure record, stop further model calls for that execution, and MUST NOT treat cached usage as free or return a business result.

#### Scenario: Uncached execution

- **WHEN** a governed triage request is sent to the model
- **THEN** it does not enable prompt caching and normal input/output usage is priced by the configured rates

#### Scenario: Unexpected cache usage

- **WHEN** a response reports nonzero cache creation or read tokens despite caching being disabled
- **THEN** the execution stops before another model request, keeps an auditable failure and the reported token counts, and does not claim a valid cost or business result; later admissions are blocked until that unpriced usage is reconciled

### Requirement: Execution records are private and bounded

The system SHALL store only metadata and server-generated bounded summaries of at most 200 Unicode code points in execution records. It MUST NOT store PDF bytes, complete document text, personal details extracted from the document, raw provider responses, tool arguments/results, credentials, or exception messages in the run, steps, logs, or client errors.

#### Scenario: Safe audit during hostile content and failures

- **WHEN** a hostile document, provider error, or tool denial is handled
- **THEN** audit rows, logs, and client errors contain only safe codes and summaries without sensitive input or provider body

#### Scenario: Summary at and beyond its limit

- **WHEN** a step summary is at the documented maximum length or exceeds it, including Unicode text
- **THEN** the boundary is enforced consistently and neither unbounded nor sensitive source text is persisted or returned

### Requirement: Only administrators can read execution history

The system SHALL expose `GET /api/v1/agent-runs` and `GET /api/v1/agent-runs/:id` to ADMIN only. It SHALL validate pagination and IDs, return ordered safe run metadata and steps, including separate cache creation/read token counts, and show the total estimated spending and configured limit. For a run with unpriced cache usage, its estimated cost SHALL be `null` and the aggregate SHALL signal `hasUnpricedUsage=true` while retaining the sum of known priced usage. Its published OpenAPI contract MUST match validated runtime requests and serialized responses. The list follows the existing API convention of page 1, page size 20 by default and at most 100, ordered newest first with ID as a stable tie-breaker.

#### Scenario: Administrator lists runs

- **WHEN** an ADMIN requests a valid page of execution history
- **THEN** the response contains ordered safe items, pagination, accumulated estimated spending, and the configured limit, without document content

#### Scenario: Administrator reads run detail

- **WHEN** an ADMIN requests an existing execution ID
- **THEN** the response contains its safe fields and ordered steps, including a refused or unfinished run, plus accumulated spending and limit

#### Scenario: Empty page and missing run

- **WHEN** an ADMIN requests an empty page or an unknown execution ID
- **THEN** the list uses a stable empty shape and the unknown ID responds 404

#### Scenario: Invalid list or detail input

- **WHEN** a client supplies an invalid page, page size, or execution ID
- **THEN** the API responds 400 using the documented validation contract

#### Scenario: Unauthorized run reading

- **WHEN** an anonymous client or a SELLER, MANAGER, or FINANCE user requests either route
- **THEN** an anonymous client receives 401 and the other roles receive 403 without revealing run content

#### Scenario: Generated API contract

- **WHEN** the OpenAPI document is generated
- **THEN** it describes both protected routes, validated response fields, and the success/error statuses emitted by the API
