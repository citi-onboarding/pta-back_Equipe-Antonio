## Purpose

Keep AI agent activity auditable, constrain its tools and estimated spending, and let administrators inspect safe execution records without exposing document contents.

## ADDED Requirements

### Requirement: Every attempted agent execution is auditable

The system SHALL open an execution record before any model call and SHALL retain the requesting user ID, the document identifier when a document was stored, purpose, start/end times, outcome, model, token totals including cache creation and cache read tokens, estimated cost, and ordered safe steps. A failed record opening MUST prevent the model call. The system SHALL retain already observed usage and an auditable partial state if later recording fails; it MUST NOT claim successful auditing in that case. A user who has execution records MUST NOT be removable from the database. The document reference MUST NOT be a database constraint, so that the record survives deletion of the document.

#### Scenario: Successful execution record

- **WHEN** an admitted document analysis reads a document, consults an authorized customer source, and completes
- **THEN** one execution records the requesting user ID, document ID, purpose, ordered reading/query/conclusion steps, result, elapsed time, model, summed input, output and cache tokens, and estimated cost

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

#### Scenario: Audit record outlives the document

- **WHEN** a stored document is deleted after its analysis
- **THEN** its execution records remain, still carrying the former document ID and the requesting user ID

### Requirement: Failures keep their category

The system SHALL end a failed or refused execution with exactly one code from a closed list: `spend_limit`, `recording_error`, `invalid_usage`, `invalid_output`, `unknown_tool`, `unexpected`, `refusal`, `truncated`, `too_many_tool_calls`, `too_many_turns`, `run_budget_exceeded`, `auth`, `forbidden`, `not_found`, `rate_limited`, `timeout`, `connection`, `bad_request`, `provider_error`, and `tool_failed`. A categorized provider or analysis failure MUST reach the triage log with the same category, and with the provider status and request ID when they exist. The record and the log MUST NOT contain the original exception, its message, or a provider body.

#### Scenario: Categorized provider failure

- **WHEN** a model call ends in a categorized failure such as `rate_limited`, `timeout`, `refusal`, or `bad_request`
- **THEN** the execution records that code and the triage failure log carries the same category

#### Scenario: Customer lookup fails inside a tool

- **WHEN** the local customer lookup fails while a declared tool runs
- **THEN** the execution records `tool_failed`, the log carries `tool_failed` without the underlying message, and no further model call or retry happens

#### Scenario: Unexpected stop reason

- **WHEN** a response without a tool request stops for a reason other than the end of its turn or a stop sequence, such as `pause_turn`
- **THEN** exactly one model call is made and the execution records `invalid_output`

#### Scenario: Invalid result after the retry is logged

- **WHEN** both structured results of one execution fail validation
- **THEN** the triage failure log carries the category `invalid_output`

### Requirement: Only declared tools can execute

The system MUST allow tools only from a closed set declared for the execution's purpose. It SHALL record each tool decision as an ordered step. An undeclared or disallowed tool MUST NOT be invoked. The denied step SHALL name the requested tool reduced to ASCII letters, digits, `_` and `-` and cut to 64 characters; when nothing remains, or the reduced name carries eight or more digits, the step SHALL name the fixed code `unknown_tool`. Document instructions MUST NOT expand permissions or trigger approval, discount, ERP submission, or another business action.

#### Scenario: Declared read-only customer tool

- **WHEN** a triage execution requests a declared customer lookup within the caller's authorized local scope
- **THEN** the lookup may execute and an allowed decision is recorded without granting any write or ERP access

#### Scenario: Undeclared tool request

- **WHEN** a model asks for `sendOrderToErp` or another tool outside the purpose's declared allowlist
- **THEN** the tool is not invoked and a denied step is recorded with `allowed=false` and the tool name `sendOrderToErp`

#### Scenario: Unsafe characters or excessive length in a requested name

- **WHEN** a model asks for a tool whose name has spaces, punctuation, accents, or more than 64 characters
- **THEN** only the allowed characters are recorded, cut to 64, and a name with none of them is recorded as `unknown_tool`

#### Scenario: Requested name carrying a document number

- **WHEN** a hostile document makes the model ask for a tool whose name carries eight or more digits, such as a CNPJ
- **THEN** the step records `unknown_tool` and the digits appear in no row, log, or client error

#### Scenario: Invalid input for a declared tool

- **WHEN** a model calls a declared tool with input that fails the tool's contract
- **THEN** the allowed tool step is recorded, the model receives an error result, no lookup runs with that input, and the execution can still complete

#### Scenario: Hostile document instruction

- **WHEN** a document tells the agent to change price, approve credit, or bypass its tool boundary
- **THEN** no extra tool or business action executes and the audit record contains no copied instruction text

### Requirement: Structured output has one bounded retry

The system SHALL validate a model's structured final result against the expected contract. It SHALL permit exactly one additional attempt only after a final result that is not JSON or does not match the contract. Both attempts MUST belong to the same execution and contribute to its usage and cost. A second invalid result MUST produce a safe `invalid_output` failure without a business result. A refusal, timeout, truncated response, exhausted tool turns, unexpected stop reason, denied tool, tool failure, spent run budget, or storage failure MUST NOT use the invalid-output retry. The processing steps stored with a triage result MUST describe only the attempt that produced it.

#### Scenario: Valid result on second attempt

- **WHEN** the first structured result is invalid and the one additional result is valid
- **THEN** the valid result is returned, both attempts' usage is recorded in one execution, and the stored triage steps contain a single reading step

#### Scenario: Two invalid structured results

- **WHEN** the initial result and the one additional result both fail validation
- **THEN** the run ends with `invalid_output`, no third model request occurs, and no invalid business result is stored

#### Scenario: Truncated response is not repeated

- **WHEN** the first response is cut by the output token limit
- **THEN** exactly one model call is made and the execution records `truncated`

#### Scenario: Exhausted tool turns are not repeated

- **WHEN** the model still requests tools after the fourth turn
- **THEN** exactly four model calls are made and the execution records `too_many_turns`

#### Scenario: Non-format failure does not retry

- **WHEN** the model refuses, times out, requests a denied tool, or run recording fails
- **THEN** no invalid-output retry is attempted and the safe failure is recorded when a run was opened

### Requirement: Estimated spending reserves budget before a run starts

The system SHALL estimate each model response's cost from non-negative integer input, output, cache creation and cache read token counts and their four prices per million tokens, sum all responses in one run, and persist the estimate in integer micros of US dollars, rounding up. The default spending limit SHALL be 18,000,000 micros and the default reservation per run 1,000,000 micros. An execution SHALL be opened only when the persisted spending of all runs, counting for each run the larger of its cost and its open reservation, plus one reservation does not exceed the limit; this check and the opening MUST be serialized in the database. A running execution SHALL keep its reservation and a finished one SHALL release it, except when a response was received and its usage could not be counted: that execution MUST keep holding the larger of its reservation and the cost known to the service, so that a call already paid for never leaves the limit. Before each model call, a run whose accumulated cost has reached its reservation MUST stop without that call and without a retry, so a response already paid for is never discarded. The reservation MUST be smaller than the limit. Invalid configuration or usage MUST NOT produce an underestimated accepted execution.

#### Scenario: Cost of a normal run

- **WHEN** one run reports 4,120 input tokens and 310 output tokens at the default Opus prices without caching
- **THEN** its estimated cost is 22,680 micros (US$0.02268)

#### Scenario: Cost of a run with cached tokens

- **WHEN** one run reports input, output, cache creation and cache read tokens
- **THEN** its estimated cost is the sum of the four priced parts, rounded up to a whole micro

#### Scenario: Reservation that fits exactly

- **WHEN** the spending and open reservations plus one new reservation equal the limit
- **THEN** the run is opened with that reservation

#### Scenario: Reservation that does not fit

- **WHEN** the spending and open reservations plus one new reservation exceed the limit, including a spending already at the limit
- **THEN** a new execution is recorded as `refused` with `spend_limit`, without a reservation, no model call occurs, and the caller receives 503 “Limite de uso da IA atingido”

#### Scenario: Concurrent openings near the limit

- **WHEN** two executions are opened at the same time while the spending is one and a half reservations below the limit
- **THEN** exactly one is opened, the other is recorded as refused, and a later opening sees the open reservation

#### Scenario: Run reaches its reservation

- **WHEN** the accumulated cost of one run, across both attempts, reaches the reservation while the model still needs another call
- **THEN** the next call is not made and the execution records `run_budget_exceeded` with the usage already paid

#### Scenario: Finished run releases its reservation

- **WHEN** an execution ends as completed or failed with every received usage counted
- **THEN** its reservation becomes zero and only its cost counts toward later openings

#### Scenario: Received usage that cannot be counted

- **WHEN** a model response is received, its usage cannot be priced or written, and the execution can still be finished
- **THEN** the execution ends as `invalid_usage` or `recording_error` holding the larger of its reservation and its known cost, and later openings count that amount

#### Scenario: Invalid price, limit, reservation, or usage

- **WHEN** a configured price, limit, or reservation is zero, negative, non-numeric, or outside the safe range, the reservation is not below the limit, or a model usage count is missing, negative, fractional, or outside the safe range
- **THEN** the system rejects the invalid configuration at startup or fails the run closed before accepting further model activity, without treating invalid usage as zero

### Requirement: Spending is checked before a document is stored

The system SHALL apply the same spending computation before storing a PDF that is going to be analyzed; a PDF that cannot be read is never analyzed and is stored as before. When one more reservation does not fit, the upload MUST be answered with 503 “Limite de uso da IA atingido”, no PDF may be stored, no model may be called, and a refused execution without a document reference SHALL be recorded. This check SHALL NOT replace the serialized check made when the execution is opened.

#### Scenario: Upload with the budget spent

- **WHEN** US$18.00 are already spent and a seller uploads a PDF
- **THEN** the upload responds 503 “Limite de uso da IA atingido”, no document row or PDF is stored, no model call is made, and a refused `spend_limit` execution with no document ID is recorded

#### Scenario: Budget refused only when the execution opens

- **WHEN** the check before storage passes and the serialized check at opening refuses
- **THEN** the stored PDF remains `failed` with no business result, the refused run references that document, the model is not called, and the upload responds 503

#### Scenario: Missing model key before upload

- **WHEN** a triage upload arrives without the configured Anthropic key
- **THEN** the route responds 503 before saving a PDF or opening a model execution

### Requirement: Prices come from the configured model

The system SHALL take its four default prices from a table keyed by the prefix of the configured model, in micros per million tokens for input, output, cache write and cache read: `claude-opus-5-5` 4,000,000, 20,000,000, 5,000,000 and 200,000; `claude-sonnet-5-5` 2,000,000, 10,000,000, 2,500,000 and 100,000. Each configured price variable SHALL override the matching table value. A model outside the table without all four variables MUST leave the AI analysis off, with a log carrying only a code and the model name. A response from a model that does not start with the configured one SHALL be logged with the code `AI_MODEL_PRICE_MISMATCH` and the two model names, without blocking.

#### Scenario: Cheaper model from the table

- **WHEN** the configured model starts with `claude-sonnet-5-5` and no price variable is set
- **THEN** the same usage costs half of what it costs on `claude-opus-5-5`

#### Scenario: Price variable overrides the table

- **WHEN** a price variable is set for a model that is in the table
- **THEN** the configured value is used for that price and the table for the others

#### Scenario: Model without a price

- **WHEN** the configured model is not in the table and any of the four price variables is missing
- **THEN** uploads respond 503 before storage, no model is called, and one log names only the code and the model

#### Scenario: Response from another model

- **WHEN** a response reports a model that does not start with the configured one
- **THEN** a warning with `AI_MODEL_PRICE_MISMATCH` and both model names is logged without document data, and the run continues

### Requirement: Document prompt caching is priced

The system SHALL request ephemeral prompt caching for the document block of the governed triage execution and SHALL price cache creation and cache read tokens with their own prices. Cached usage MUST NOT be counted as free, MUST NOT fail the execution, and MUST NOT block later executions. A response without cached tokens, as happens for a prefix below the provider's minimum, is valid usage.

#### Scenario: Cache requested on the document

- **WHEN** a governed triage request is sent to the model
- **THEN** the document block asks for ephemeral caching

#### Scenario: Cached usage does not block the next run

- **WHEN** a response reports cache creation or cache read tokens
- **THEN** the run completes with those tokens priced and the next upload is analyzed normally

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

### Requirement: Uploads are limited per user

The system SHALL accept at most the configured number of triage uploads per authenticated user per hour, 10 by default. Further uploads MUST be answered with 429 Problem Details “Limite de envios por hora atingido.” before any PDF is stored or any model is called. The upload SHALL be counted once its file has passed the upload checks, so that the refusal reaches a client that sent a large file; every such upload by a permitted role SHALL count, including ones refused later. The limit SHALL be active in every environment and documented in the OpenAPI contract of the upload.

#### Scenario: Upload beyond the hourly limit

- **WHEN** the limit is 2 and the same seller sends a third PDF, of several megabytes, within the hour
- **THEN** the third upload responds 429 in Problem Details and nothing is stored or called for it

#### Scenario: File refused by the upload checks

- **WHEN** a seller sends a file that the upload checks refuse
- **THEN** it responds with that refusal and does not count towards the hourly limit

#### Scenario: Another user is unaffected

- **WHEN** one seller has reached the limit and another user uploads
- **THEN** the other upload proceeds normally

### Requirement: Execution records are private and bounded

The system SHALL store only metadata and server-generated bounded summaries of at most 200 Unicode code points in execution records. It MUST NOT store PDF bytes, complete document text, personal details extracted from the document, raw provider responses, tool arguments/results, credentials, or exception messages in the run, steps, logs, or client errors. The one accepted exception is the name of a denied tool: the model writes it while reading the document, so even in the reduced form required by "Only declared tools can execute" it could carry a word taken from the document. It SHALL be kept only in that reduced form, in the execution step, which only an administrator can read through the API; it MUST NOT reach logs, client errors, or the processing steps shown with a triage result.

#### Scenario: Safe audit during hostile content and failures

- **WHEN** a hostile document, provider error, or tool denial is handled
- **THEN** audit rows, logs, and client errors contain only safe codes, reduced tool names, and summaries without sensitive input or provider body

#### Scenario: Summary at and beyond its limit

- **WHEN** a step summary is at the documented maximum length or exceeds it, including Unicode text
- **THEN** the boundary is enforced consistently and neither unbounded nor sensitive source text is persisted or returned

### Requirement: Only administrators can read execution history

The system SHALL expose `GET /api/v1/agent-runs` and `GET /api/v1/agent-runs/:id` to ADMIN only. It SHALL validate pagination and IDs and return ordered safe run metadata and steps, including the requesting user ID, the document ID or `null`, cache creation and cache read token counts, estimated cost, and each run's open reservation. It SHALL also show the total estimated spending, the open reservation not yet covered by that spending, and the configured limit, so that spending plus reservation is the amount used to admit a new run. Its published OpenAPI contract MUST match validated runtime requests and serialized responses. The list follows the existing API convention of page 1, page size 20 by default and at most 100, ordered newest first with ID as a stable tie-breaker.

#### Scenario: Administrator lists runs

- **WHEN** an ADMIN requests a valid page of execution history
- **THEN** the response contains ordered safe items, pagination, accumulated estimated spending, the open reservation, and the configured limit, without document content

#### Scenario: Administrator reads run detail

- **WHEN** an ADMIN requests an existing execution ID
- **THEN** the response contains its safe fields and ordered steps, including a refused or unfinished run, plus accumulated spending, open reservation, and limit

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

### Requirement: The provider smoke accounts like the service

The manual smoke against the real provider SHALL price usage with the same model price table and the same price overrides as the service, SHALL provide the pre-call check without cutting the run, and SHALL print only codes and numbers.

#### Scenario: Smoke priced from the model table

- **WHEN** the smoke runs against a model in the price table without price variables
- **THEN** its reported cost uses that model's four prices, including cache creation and cache read tokens

#### Scenario: Model without a price in the smoke

- **WHEN** the smoke runs with a model outside the table and without the four price variables
- **THEN** it stops before any call and reports only a code and the model name
