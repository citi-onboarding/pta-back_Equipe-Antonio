## ADDED Requirements

### Requirement: Abandoned executions release unspent reservations

Before deciding whether a new governed execution fits, the system SHALL close executions still running after more than ten minutes without recorded activity. It SHALL record `failed`, `abandoned` and an end time, zero the reservation and preserve actual recorded usage and steps. The cleanup and serialized budget decision MUST commit atomically. A run with recent activity MUST retain its reservation even when its start time predates the cutoff. A terminal execution MUST retain its state and accounting.

#### Scenario: Recovery permits a new upload at the spending limit

- **WHEN** an old inactive execution with some recorded cost holds the reservation that would block a new upload
- **THEN** the next pre-storage check recovers it and the upload can open a new execution, with the old cost still counted, the old reservation zeroed and the prior audit steps retained

#### Scenario: Active, boundary and terminal executions

- **WHEN** admissions inspect an older run with recent activity, a run exactly ten minutes inactive and a terminal run holding uncounted usage
- **THEN** none of those runs changes state or accounting, and their reservations remain counted

#### Scenario: Concurrent admission and late writes

- **WHEN** two admissions contend for the last available reservation after recovery and an abandoned worker later tries to continue
- **THEN** the reservation is reclaimed once, at most one new execution obtains the remaining reservation, and late writes never reopen or overwrite a recovered execution

#### Scenario: Activity commits during recovery

- **WHEN** the system starts inspecting an old execution while that execution records progress
- **THEN** activity committed before recovery acquires the execution lock keeps the execution running and its reservation counted

#### Scenario: A worker resumes after call authorization expires

- **WHEN** a worker had recorded progress for a paid call, but resumes after the authorization's inactivity interval without having dispatched that call
- **THEN** it does not start a paid call using the expired authorization

#### Scenario: Late received usage cannot be counted

- **WHEN** a worker reports after recovery that it received a response whose usage it cannot count
- **THEN** the execution retains its abandoned state and end time and holds the larger of an existing hold and the conservative amount needed for the received usage

#### Scenario: Recovery fails midway through serialized admission

- **WHEN** the system cannot record the related document failure or the budget decision cannot be saved
- **THEN** the serialized decision is rolled back with the execution state, document state and reservation unchanged

## MODIFIED Requirements

### Requirement: Failures keep their category

The system SHALL end a failed or refused execution with exactly one code from a closed list: `spend_limit`, `recording_error`, `invalid_usage`, `invalid_output`, `unknown_tool`, `unexpected`, `refusal`, `truncated`, `too_many_tool_calls`, `too_many_turns`, `run_budget_exceeded`, `auth`, `forbidden`, `not_found`, `rate_limited`, `timeout`, `connection`, `bad_request`, `provider_error`, `tool_failed`, and `abandoned`. A categorized provider or analysis failure MUST reach the triage log with the same category, and with the provider status and request ID when they exist. The record and the log MUST NOT contain the original exception, its message, or a provider body.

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

### Requirement: Estimated spending reserves budget before a run starts

The system SHALL estimate each model response's cost from non-negative integer input, output, cache creation and cache read token counts and their four prices per million tokens, sum all responses in one run, and persist the estimate in integer micros of US dollars, rounding up. The default spending limit SHALL be 18,000,000 micros and the default reservation per run 1,000,000 micros. An execution SHALL be opened only when the persisted spending of all runs, counting for each run the larger of its cost and its open reservation, plus one reservation does not exceed the limit; this check and the opening MUST be serialized in the database. A running execution SHALL keep its reservation until it finishes or is recovered as abandoned and a finished one SHALL release it, except when a response was received and its usage could not be counted: that execution MUST keep holding the larger of its reservation and the cost known to the service, so that a call already paid for never leaves the limit. Before each model call, a run whose accumulated cost has reached its reservation MUST stop without that call and without a retry, so a response already paid for is never discarded. The reservation MUST be smaller than the limit. Invalid configuration or usage MUST NOT produce an underestimated accepted execution.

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

The system SHALL recover abandoned executions and apply the same spending computation before storing a PDF that is going to be analyzed; a PDF that cannot be read is never analyzed and is stored as before. When one more reservation does not fit, the upload MUST be answered with 503 “Limite de uso da IA atingido”, no PDF may be stored, no model may be called, and a refused execution without a document reference SHALL be recorded. This check SHALL NOT replace the serialized check made when the execution is opened.

#### Scenario: Upload with the budget spent

- **WHEN** US$18.00 are already spent and a seller uploads a PDF
- **THEN** the upload responds 503 “Limite de uso da IA atingido”, no document row or PDF is stored, no model call is made, and a refused `spend_limit` execution with no document ID is recorded

#### Scenario: Budget refused only when the execution opens

- **WHEN** the check before storage passes and the serialized check at opening refuses
- **THEN** the stored PDF remains `failed` with no business result, the refused run references that document, the model is not called, and the upload responds 503

#### Scenario: Missing model key before upload

- **WHEN** a triage upload arrives without the configured Anthropic key
- **THEN** the route responds 503 before saving a PDF or opening a model execution

### Requirement: Triage analysis needs an explicit switch

The system SHALL analyze uploaded PDFs only when a provider credential is configured and the triage switch is explicitly on. The switch MUST be off by default. While it is off, uploads within the bounded discard limit MUST be answered with 503 without parsing or storing a PDF, recording an execution, or calling the model. A request above the discard limit MUST receive 413. The switch SHALL accept only `true` or `false` in lowercase, and any other value MUST stop the service from starting. Reading the execution history SHALL NOT depend on the switch.

#### Scenario: Credential configured and switch off

- **WHEN** a seller uploads a readable or an unreadable PDF while the provider credential is configured and the switch is absent or `false`
- **THEN** the upload responds 503 within the discard limit, no PDF is parsed or stored, no execution is recorded, and no model is called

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

The system SHALL accept at most the configured number of triage uploads per authenticated user per hour, 10 by default. Further uploads MUST be answered with 429 Problem Details “Limite de envios por hora atingido.” before any PDF is stored or any model is called. The upload SHALL be counted once its file has passed the upload checks, so that the refusal reaches a client that sent a large file; every such upload by a permitted role SHALL count, including ones refused later. Unavailable uploads SHALL bypass the per-user upload counter because the PDF checks are skipped. The limit SHALL be active whenever triage can analyze an upload, in every environment, and documented in the OpenAPI contract of the upload.

#### Scenario: Upload beyond the hourly limit

- **WHEN** the limit is 2 and the same seller sends a third PDF, of several megabytes, within the hour
- **THEN** the third upload responds 429 in Problem Details and nothing is stored or called for it

#### Scenario: File refused by the upload checks

- **WHEN** a seller sends a file that the upload checks refuse
- **THEN** it responds with that refusal and does not count towards the hourly limit

#### Scenario: Another user is unaffected

- **WHEN** one seller has reached the limit and another user uploads
- **THEN** the other upload proceeds normally
