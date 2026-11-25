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

### Requirement: Protected operations and freshness

The service SHALL accept an hourly scheduler trigger, provide an equivalent local command and report the last successful round to signed-in users.

#### Scenario: Authorized invocation

- **WHEN** the scheduler supplies the correct secret or an administrator is authenticated through S1-01
- **THEN** the service accepts the synchronization request

#### Scenario: Unauthorized invocation

- **WHEN** a caller has neither a valid scheduler secret nor an authenticated administrator role
- **THEN** the service denies execution before contacting the ERP

#### Scenario: Local operator runs synchronization

- **WHEN** an operator invokes `pnpm sync:erp` with the server environment configured
- **THEN** the same synchronization and recovery rules apply as for a scheduled round

#### Scenario: Signed-in user checks freshness

- **WHEN** a signed-in user checks freshness
- **THEN** the service reports the most recent fully successful synchronization time, or indicates that none has completed

#### Scenario: Anonymous status request

- **WHEN** a caller requests freshness without a valid session
- **THEN** the service denies access to the status
