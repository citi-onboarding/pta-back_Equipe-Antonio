# erp-sync Specification

## Purpose

Give the portal a durable copy of the ERP listings and let operators see when all three resources were last synchronized successfully.

## Requirements

### Requirement: Server configuration

The server SHALL read the ERP base URL, team key and scheduler secret from its environment and keep both credentials private. It SHALL refuse to start with an ERP address that skips TLS outside the local machine or with a short scheduler secret, and SHALL bound every wait for a database connection.

#### Scenario: Operator configures synchronization

- **WHEN** the operator supplies ERP_API_URL, ERP_API_KEY and SYNC_CRON_SECRET with valid values
- **THEN** the server configuration makes all three values available for synchronization

#### Scenario: ERP address without TLS

- **WHEN** ERP_API_URL uses http and its host is not localhost, 127.0.0.1 or [::1]
- **THEN** the server refuses to start with a message that names ERP_API_URL

#### Scenario: ERP address with a path

- **WHEN** ERP_API_URL includes a path, such as `https://erp.example.com/api`
- **THEN** startup fails and names ERP_API_URL, because the client resolves the ERP routes from the host root

#### Scenario: Short scheduler secret

- **WHEN** SYNC_CRON_SECRET has fewer than 32 characters
- **THEN** the server refuses to start with a message that names SYNC_CRON_SECRET and does not repeat its value

#### Scenario: Database connection wait

- **WHEN** DATABASE_CONNECTION_TIMEOUT_MS is unset or empty
- **THEN** every wait for a database connection, including a wait for a full pool, gives up after 5000 milliseconds; a positive integer replaces that limit, and zero, a negative or a fractional value refuses to start

### Requirement: Incremental local copy

The service SHALL synchronize every page of customers, products and published receivables, preserve integer cents and update existing records by ERP identifier. Products and receivables are read incrementally; customers are read in full on every round, so that seller changes are compared even when the ERP keeps a customer's modification time.

#### Scenario: Initial load spans pages

- **WHEN** the ERP returns multiple pages on the first run
- **THEN** records from every page become available locally, with customer and product codes, receivable numbers and monetary amounts preserved

#### Scenario: Later round receives an update twice

- **WHEN** a customer's credit limit changes after a completed round
- **THEN** the next round reads every customer again and requests products and receivables changed since the previous synchronization, and replaying the update leaves one customer with the new limit

#### Scenario: Every round reads all customers

- **WHEN** a round starts a new customer scan after a completed round
- **THEN** customers are requested without a modification filter, while products and receivables keep the incremental filter

#### Scenario: Listing changes while pages are read

- **WHEN** the ERP changes a paginated listing during a scan and the responses reveal a changed total or repeated ERP identifier
- **THEN** the round does not report a fully successful synchronization or advance the completed incremental boundary past records that may have been omitted, and a later invocation replays the affected resource

#### Scenario: Resumed scan sees a changed total

- **WHEN** an invocation resumes a scan from a saved page and the ERP now reports a listing total different from the one saved with that page
- **THEN** the round does not report a fully successful synchronization, keeps the completed incremental boundary, and the resource restarts from page 1 with its original filter

#### Scenario: Resume a scan without a saved listing total

- **WHEN** an interrupted scan created before listing totals were retained points to a page after the first
- **THEN** the next invocation replays that resource from page 1 with its original incremental filter and does not advance the completed boundary based on the old checkpoint

#### Scenario: Resume a pending resource

- **WHEN** a prior invocation saved some pages of receivables or reset that scan to page 1 after detecting pagination drift, then stopped before the resource completed
- **THEN** the next invocation resumes receivables before starting new scans of customers and products

### Requirement: Customer seller history

The service SHALL keep a history of seller changes for every copied customer. Each change records the customer, the previous seller, the new seller, the ERP modification time of the record that carried the change and the time the change was detected. The history is written atomically with the page that revealed the change. This history supports the decision that a former seller keeps seeing the customer only for the period they served; enforcing that visibility rule is outside this requirement. The ERP modification time dates the change only when the ERP updates it together with the seller; otherwise it predates the change, and the detection time is the reliable upper bound of when the change happened.

#### Scenario: Customer moves to another seller

- **WHEN** a synchronized customer served by seller V01 arrives from the ERP with seller V02
- **THEN** one seller change is recorded with V01 as previous seller, V02 as new seller, the ERP modification time of the incoming record and the detection time, and the customer copy shows V02

#### Scenario: Same page is replayed

- **WHEN** the page that revealed a seller change is saved again
- **THEN** no further seller change is recorded for that customer

#### Scenario: Seller change without a new ERP modification time

- **WHEN** a customer's seller changes in the ERP while its ERP modification time stays the same as in the local copy
- **THEN** the next round records the seller change and the customer copy shows the new seller

#### Scenario: Second seller change with the same ERP modification time

- **WHEN** a customer moves from seller A to B and back to A, both changes carrying the same ERP modification time
- **THEN** the pages and checkpoints are saved, the customer copy shows A, and both changes are recorded in order

#### Scenario: Page with a seller change fails

- **WHEN** a page that contains a seller change cannot be saved completely
- **THEN** no seller change from that page is recorded and the customer keeps its previous seller

#### Scenario: Customer copied for the first time

- **WHEN** a customer that has no local copy yet arrives from the ERP
- **THEN** the customer is stored without a seller change, because there is no previous seller to compare

### Requirement: Recovery within the time budget

A round SHALL finish in less than five minutes, retain its committed progress, respect ERP retry delays and resume incomplete work on a subsequent invocation.

#### Scenario: Temporary outage clears

- **WHEN** a page request fails temporarily and the ERP recovers within the available time
- **THEN** the service retries after waiting and commits the recovered page

#### Scenario: Transient failure survives the client retry

- **WHEN** a listing remains temporarily unavailable or its connection fails and then recovers within the round's remaining time
- **THEN** the service retries within the deadline and saves the page without advancing its checkpoint during unsuccessful attempts

#### Scenario: Gateway failure clears

- **WHEN** the ERP host answers 502 or 504 to a listing and the listing recovers within the round's remaining time
- **THEN** the service retries within the deadline and saves the page

#### Scenario: Retry-After uses an HTTP date

- **WHEN** the ERP supplies a valid future HTTP date in Retry-After on a rate-limited response
- **THEN** the service respects that date across invocations and makes no new ERP request before it

#### Scenario: Retry-After date is in the past

- **WHEN** the ERP supplies a valid HTTP date that has already passed
- **THEN** the date creates no future cooldown, and a retry can proceed immediately if the round still has time

#### Scenario: Retry-After date contains a leap second

- **WHEN** the ERP supplies a valid HTTP date ending in a UTC leap second (`23:59:60`)
- **THEN** the date is accepted as the next UTC second for retry timing instead of being discarded as malformed

#### Scenario: Retry-After is malformed

- **WHEN** the ERP supplies a Retry-After value that is neither nonnegative delay seconds nor a valid HTTP date
- **THEN** the value creates no invented retry delay or cooldown, and the failed request retains its failure kind

#### Scenario: Retry-After delay cannot be represented safely

- **WHEN** the ERP supplies nonnegative delay seconds too large to represent as a valid future cooldown time
- **THEN** the round reports a rate-limited failure without attempting an invalid wait or storing an invalid cooldown time

#### Scenario: Quota wait exceeds remaining time

- **WHEN** the ERP returns 429 with a Retry-After extending beyond the round's deadline after a page has been saved
- **THEN** the round returns before five minutes, leaves the last complete success unchanged, and resumes unfinished work once the delay has elapsed

#### Scenario: Failure during persistence

- **WHEN** a page cannot be saved completely
- **THEN** previously committed data remains available and a later successful run can recover every record on the failed page

#### Scenario: Database work reaches the round deadline

- **WHEN** waiting for a database connection, lock, read or write would exceed the round's remaining time
- **THEN** the round stops within its time budget, preserves committed pages and does not report a fully successful synchronization

### Requirement: Round outcome

Every round SHALL report whether it completed, was interrupted, failed or was skipped during a rate-limit cooldown. The service SHALL keep the most recent fully successful synchronization time and record the latest failure without credentials or record data. The server log SHALL record every round result, without credentials, record data or database error messages.

#### Scenario: Round completes

- **WHEN** all pages of customers, products and receivables are saved within the time budget
- **THEN** the round reports completed and the most recent fully successful synchronization time becomes the time the round finished

#### Scenario: Round runs out of time

- **WHEN** a round reaches its deadline before every resource is saved, either between ERP requests or by cutting a request for a resource of which the round has already saved a page
- **THEN** the round reports interrupted and the most recent fully successful synchronization time is unchanged

#### Scenario: ERP rejects the round

- **WHEN** the ERP rejects the team key during a round
- **THEN** the round reports failed with the rejected-credentials kind, the failure time and kind are recorded, and the most recent fully successful synchronization time is unchanged

#### Scenario: Rate-limit delay outlives the round

- **WHEN** the ERP answers 429 with a Retry-After longer than the time left in the round
- **THEN** the round reports failed with the rate-limited kind and the end of the advertised delay is retained across invocations

#### Scenario: Rate-limit delay is longer than a day

- **WHEN** the ERP advertises a Retry-After longer than 24 hours
- **THEN** the cooldown is recorded for 24 hours, so a wrong header cannot stop the synchronization for longer

#### Scenario: Trigger during the cooldown

- **WHEN** a round is triggered before a retained rate-limit delay has ended
- **THEN** the round makes no ERP request and reports the time the delay ends

#### Scenario: Cooldown is recorded while another trigger waits for the lease

- **WHEN** one round records a future cooldown before a waiting trigger acquires the lease
- **THEN** the waiting trigger makes no ERP request and reports the retained cooldown

#### Scenario: Cooldown has ended

- **WHEN** a round is triggered after the retained rate-limit delay has ended
- **THEN** the round contacts the ERP again and can complete

#### Scenario: ERP value outside the stored range

- **WHEN** an integer from the ERP is outside the PostgreSQL `INTEGER` range (-2147483648 to 2147483647)
- **THEN** the round fails as an invalid payload without saving that page or quoting the value

#### Scenario: ERP request stalls

- **WHEN** an ERP request does not answer before the round deadline and the round has saved no page of the requested resource
- **THEN** the request is cancelled and the round reports failed with the timeout kind, without the team key

#### Scenario: Listing stalls after other resources were saved

- **WHEN** a round has saved the customers and the first products request does not answer before the round deadline
- **THEN** the round reports failed with the timeout kind, the saved customer pages are kept and the most recent fully successful synchronization time is unchanged

#### Scenario: Round result is logged

- **WHEN** a round completes, is interrupted, is skipped during a cooldown or finds another round running
- **THEN** the server log records the result and the round duration

#### Scenario: Failed round is logged

- **WHEN** a round fails
- **THEN** the server log records the failure kind, the error class, any HTTP status and error code, and the error message only when the synchronization or the ERP client wrote it; the team key, record data and database error messages are never logged

#### Scenario: Error raised before a result

- **WHEN** a round raises an error before it has a result, such as an unreachable database
- **THEN** the server log records it with the same safe details and the caller still receives the error

#### Scenario: Lease release fails

- **WHEN** the round's outcome is recorded but releasing the lease fails
- **THEN** the round still reports its result, the failure is logged and the lease expires on its own

### Requirement: One round at a time

The service SHALL let only one round write synchronized data at a time, including across separate invocations, and SHALL let a new round start after an abandoned one expires.

#### Scenario: Overlapping trigger

- **WHEN** a round is triggered while another round is still running
- **THEN** the new trigger makes no ERP request, changes no data and reports that a round is already running

#### Scenario: Trigger while the running round writes a page

- **WHEN** a second trigger waits for the lease longer than the lock wait because the running round is writing a page
- **THEN** the second trigger reports that a round is already running and does not contact the ERP

#### Scenario: Abandoned round expires

- **WHEN** a round is triggered after a previous round stopped without finishing and its time allowance has passed
- **THEN** the new round runs and can complete

#### Scenario: Round loses its turn

- **WHEN** a round tries to save a page after another round has taken over
- **THEN** that page and its progress are not saved, the round reports failed with the lease-lost kind, and the newer round keeps its progress

### Requirement: Protected operations and freshness

The service SHALL accept an hourly scheduler trigger, provide an equivalent local command and report the last successful round to signed-in users.

#### Scenario: Authorized invocation

- **WHEN** the scheduler supplies the correct secret or an administrator is authenticated through S1-01
- **THEN** the service accepts the synchronization request

#### Scenario: Unauthorized invocation

- **WHEN** a caller has neither a valid scheduler secret nor an authenticated administrator role
- **THEN** the service denies execution with 401 or 403 before contacting the ERP, and the response does not reveal the secret

#### Scenario: Synchronization not configured

- **WHEN** an authorized trigger arrives while the ERP address or team key is missing from the server environment
- **THEN** the service answers 503 without contacting the ERP

#### Scenario: Trigger reports the round result

- **WHEN** an authorized trigger runs a round
- **THEN** the response reports the round result: 200 for completed, interrupted or cooling down (with the end of the delay), 409 when a round is already running, and 502 with the failure kind when the round failed

#### Scenario: Local operator runs synchronization

- **WHEN** an operator invokes `pnpm sync:erp` with the server environment configured
- **THEN** the same synchronization and recovery rules apply as for a scheduled round, the command prints the round result without credentials, and it exits successfully unless the round failed or another round was running

#### Scenario: Local command without ERP configuration

- **WHEN** an operator invokes `pnpm sync:erp` while the ERP address or team key is missing
- **THEN** the command explains which settings are missing, makes no ERP request and exits with a failure code

#### Scenario: Signed-in user checks freshness

- **WHEN** a signed-in user checks freshness
- **THEN** the service reports the most recent fully successful synchronization time, the latest attempt and its result, or indicates that none has completed

#### Scenario: Anonymous status request

- **WHEN** a caller requests freshness without a valid session
- **THEN** the service denies access to the status

### Requirement: Run record for every started round

Every synchronization round that starts SHALL keep its own run record, whether the scheduler, an administrator or the local command triggered it. A round starts when it holds the turn to write and no rate-limit cooldown is active. The record SHALL exist before the round makes its first ERP request and SHALL hold the following fields:

- the kind;
- the start time and end time;
- the result: running, completed, interrupted or failed;
- the number of records the round saved for customers, for products and for receivables;
- the number of rate-limit waits the round performed;
- the number of retries after an ERP outage or a network failure;
- on failure, a fixed failure code and, when the ERP answered, its HTTP status.

A later round SHALL never replace an earlier record. A record SHALL never contain the ERP key, the scheduler secret, a session token, request or response headers or bodies, exception messages or synchronized customer, product or receivable data.

#### Scenario: Round starts

- **WHEN** a round starts
- **THEN** before the first ERP request a run record exists with kind `erp_sync`, the start time, result `running`, no end time and every count at zero

#### Scenario: Round completes

- **WHEN** a round saves every page of customers, products and receivables within its time budget
- **THEN** its run record ends `completed`, has an end time and no failure code, and counts exactly the records the round saved for each resource

#### Scenario: Round completes after waiting for the rate limit

- **WHEN** the ERP answers 429 with a Retry-After that fits in the time left, the round waits, and the round then saves every page
- **THEN** its run record ends `completed` with one rate-limit wait for each wait performed, and with the records saved before and after the wait

#### Scenario: Round completes after an outage clears

- **WHEN** the ERP answers 502, 503 or 504, or the connection fails, and a retry within the round succeeds
- **THEN** its run record ends `completed` with one outage retry for each retry performed

#### Scenario: Round runs out of time

- **WHEN** a round reaches its deadline before every resource is saved
- **THEN** its run record ends `interrupted` with the records saved until then and no failure code

#### Scenario: Rate-limit delay outlives the round

- **WHEN** after saving pages the ERP answers 429 with a Retry-After longer than the time left in the round
- **THEN** its run record ends `failed` with failure code `rate_limited` and HTTP status 429, and it keeps the records saved before the failure; the cooldown is still retained for later triggers

#### Scenario: ERP outage persists

- **WHEN** after saving pages the ERP keeps answering 503 through every retry the round allows
- **THEN** its run record ends `failed` with failure code `unavailable` and HTTP status 503, it keeps the records saved before the failure, and those records stay in the local copy

#### Scenario: ERP answers an undocumented server error

- **WHEN** the ERP answers 500 to a listing
- **THEN** its run record ends `failed` with failure code `unexpected` and HTTP status 500

#### Scenario: Failure while saving a page

- **WHEN** saving a page fails
- **THEN** the records of that page are not counted, and the run record ends `failed` with the records of the pages saved before it

#### Scenario: Listing changes while pages are read

- **WHEN** a round discards a page and restarts a scan because the ERP listing changed while it was being read
- **THEN** the records of the discarded page are not counted

#### Scenario: Record holds no sensitive data

- **WHEN** a round fails with an error whose message, headers or body contain the ERP key, a token or customer data
- **THEN** the run record holds only the fixed failure code, the HTTP status, the counts and the times, and none of those values

#### Scenario: Rounds in sequence

- **WHEN** two rounds start one after the other
- **THEN** each has its own run record, and the second round leaves the first record unchanged

#### Scenario: Trigger that does not start a round

- **WHEN** a trigger finds a rate-limit cooldown, finds another round running, or finds the ERP not configured
- **THEN** no run record is created

#### Scenario: Run record cannot be created

- **WHEN** a round holds the turn but its run record cannot be saved
- **THEN** the round makes no ERP request and reports failed, and the latest synchronization attempt is recorded as failed

#### Scenario: Round result and run record stay consistent

- **WHEN** a round finishes and its result is recorded as the latest synchronization attempt
- **THEN** its run record shows the same result, and if the result cannot be recorded, the run record is left `running`

#### Scenario: Abandoned run record is closed

- **WHEN** a round starts while an earlier run record is still `running` because its round crashed, lost its turn or could not record its result
- **THEN** that earlier record ends `interrupted` with failure code `abandoned`, and its end time is the time the new round closed it

#### Scenario: Local command keeps a run record

- **WHEN** an operator runs `pnpm sync:erp` and the round starts
- **THEN** the round keeps a run record like a scheduled round

### Requirement: Run history for administrators

An administrator SHALL be able to read the run records through `GET /api/v1/erp-sync/runs`, newest first, ordered by start time and then by creation order. The route SHALL accept the optional query parameters `page` (integer from 1, default 1) and `pageSize` (integer from 1 to 100, default 20), and SHALL answer with:

- the requested page of records;
- the page and the page size;
- the total number of records.

Each record SHALL report the following fields:

- its identifier and kind (`erp_sync`, or `history_load`, which is reserved for the legacy data load);
- its start time and its end time, or null when it has none, both as UTC ISO 8601 timestamps;
- its result;
- its failure code and HTTP status, or null when it has none;
- the records saved per resource and in total;
- its rate-limit waits and its outage retries.

Only the ADMIN role SHALL read the history, and the server SHALL check the role before reading any record.

#### Scenario: Administrator reads the history

- **WHEN** an authenticated administrator requests `GET /api/v1/erp-sync/runs` after three rounds
- **THEN** the service answers 200 with the three records newest first, `page` 1, `pageSize` 20 and `total` 3, each with the fields of the contract only

#### Scenario: Administrator pages through the history

- **WHEN** an administrator requests page 2 with page size 2 while five records exist
- **THEN** the service answers 200 with the third and fourth newest records and `total` 5, and a page beyond the last one answers 200 with no records and `total` 5

#### Scenario: Round still running

- **WHEN** an administrator reads the history while a round is running
- **THEN** that record shows result `running` and a null end time

#### Scenario: No round yet

- **WHEN** an administrator reads the history before any round has started
- **THEN** the service answers 200 with no records and `total` 0

#### Scenario: Invalid paging

- **WHEN** an administrator sends `page` below 1, `pageSize` above 100 or below 1, or a value that is not an integer
- **THEN** the service answers 400 with a Problem Details body and reads no record

#### Scenario: Other roles are refused

- **WHEN** a signed-in SELLER, MANAGER or FINANCE user requests the history
- **THEN** the service answers 403 and reads no record

#### Scenario: Anonymous or invalid session

- **WHEN** a caller without a session or with an invalid or expired session requests the history
- **THEN** the service answers 401 and reads no record

#### Scenario: Scheduler secret does not grant access

- **WHEN** a caller presents only the valid scheduler secret
- **THEN** the service answers 401 and reads no record, and the published API contract lists only the session scheme for this route

### Requirement: Invalid server-generated synchronization responses

The API SHALL treat a server-generated synchronization response that violates its response contract as an internal error. It SHALL answer with generic 500 Problem Details and record a request-correlated error without a response body, credential, or validation detail.

#### Scenario: Malformed round result

- **WHEN** an authorized synchronization trigger produces a response with an invalid result field
- **THEN** the API returns generic 500 Problem Details and logs a fixed response-schema error with request context, without logging the scheduler secret

#### Scenario: Malformed status result

- **WHEN** an authenticated freshness request produces a response with an invalid status field
- **THEN** the API returns generic 500 Problem Details and logs a fixed response-schema error with request context

#### Scenario: Malformed run history

- **WHEN** an administrator requests run history and a stored run produces an invalid response field
- **THEN** the API returns generic 500 Problem Details and logs a fixed response-schema error with request context, without logging the stored record

#### Scenario: Invalid history paging remains a client error

- **WHEN** an administrator requests run history with `page=abc`
- **THEN** the API returns 400 Problem Details without reading runs
