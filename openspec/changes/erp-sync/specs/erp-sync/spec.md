## Purpose

Give the portal a durable copy of the ERP listings and let operators see when all three resources were last synchronized successfully.

## ADDED Requirements

### Requirement: Server configuration

The server SHALL read the ERP base URL, team key and scheduler secret from its environment and keep both credentials private.

#### Scenario: Operator configures synchronization

- **WHEN** the operator supplies ERP_API_URL, ERP_API_KEY and SYNC_CRON_SECRET with valid values
- **THEN** the server configuration makes all three values available for synchronization

### Requirement: Incremental local copy

The service SHALL synchronize every page of customers, products and published receivables, preserve integer cents and update existing records by ERP identifier.

#### Scenario: Initial load spans pages

- **WHEN** the ERP returns multiple pages on the first run
- **THEN** records from every page become available locally, with customer and product codes, receivable numbers and monetary amounts preserved

#### Scenario: Later round receives an update twice

- **WHEN** a customer's credit limit changes after a completed round
- **THEN** the next round requests changes since the previous synchronization, and replaying the update leaves one customer with the new limit

### Requirement: Recovery within the time budget

A round SHALL finish in less than five minutes, retain its committed progress, respect ERP retry delays and resume incomplete work on a subsequent invocation.

#### Scenario: Temporary outage clears

- **WHEN** a page request fails temporarily and the ERP recovers within the available time
- **THEN** the service retries after waiting and commits the recovered page

#### Scenario: Quota wait exceeds remaining time

- **WHEN** the ERP returns 429 with a Retry-After extending beyond the round's deadline after a page has been saved
- **THEN** the round returns before five minutes, leaves the last complete success unchanged, and resumes unfinished work once the delay has elapsed

#### Scenario: Failure during persistence

- **WHEN** a page cannot be saved completely
- **THEN** previously committed data remains available and a later successful run can recover every record on the failed page

### Requirement: Round outcome

Every round SHALL report whether it completed, was interrupted, failed or was skipped during a rate-limit cooldown. The service SHALL keep the most recent fully successful synchronization time and record the latest failure without credentials or record data.

#### Scenario: Round completes

- **WHEN** all pages of customers, products and receivables are saved within the time budget
- **THEN** the round reports completed and the most recent fully successful synchronization time becomes the time the round finished

#### Scenario: Round runs out of time

- **WHEN** a round reaches its deadline before every resource is saved
- **THEN** the round reports interrupted and the most recent fully successful synchronization time is unchanged

#### Scenario: ERP rejects the round

- **WHEN** the ERP rejects the team key during a round
- **THEN** the round reports failed with the rejected-credentials kind, the failure time and kind are recorded, and the most recent fully successful synchronization time is unchanged

#### Scenario: Rate-limit delay outlives the round

- **WHEN** the ERP answers 429 with a Retry-After longer than the time left in the round
- **THEN** the round reports failed with the rate-limited kind and the end of the advertised delay is retained across invocations

#### Scenario: Trigger during the cooldown

- **WHEN** a round is triggered before a retained rate-limit delay has ended
- **THEN** the round makes no ERP request and reports the time the delay ends

#### Scenario: Cooldown has ended

- **WHEN** a round is triggered after the retained rate-limit delay has ended
- **THEN** the round contacts the ERP again and can complete

#### Scenario: ERP request stalls

- **WHEN** an ERP request does not answer before the round deadline
- **THEN** the request is cancelled and reported as a timeout without the team key

### Requirement: One round at a time

The service SHALL let only one round write synchronized data at a time, including across separate invocations, and SHALL let a new round start after an abandoned one expires.

#### Scenario: Overlapping trigger

- **WHEN** a round is triggered while another round is still running
- **THEN** the new trigger makes no ERP request, changes no data and reports that a round is already running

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
