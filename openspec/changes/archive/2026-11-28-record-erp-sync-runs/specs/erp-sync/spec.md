## ADDED Requirements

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
