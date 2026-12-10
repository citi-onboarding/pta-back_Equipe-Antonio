## MODIFIED Requirements

### Requirement: One round at a time

The service SHALL let only one round write synchronized data at a time, including across separate invocations. A customer refresh SHALL hold the same turn while it reads and stores one customer. The service SHALL let a new round start after an abandoned one expires.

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

#### Scenario: Trigger during a customer refresh (T16)

- **WHEN** a round is triggered while a customer refresh holds the turn
- **THEN** the trigger reports that a round is already running, makes no ERP request and writes no checkpoint, run record or status
- **AND** the refresh completes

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
- **THEN** the response reports the round result: 200 for completed, interrupted or cooling down (with the end of the delay), 409 when a round is already running or a customer refresh holds the turn, and 502 with the failure kind when the round failed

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
