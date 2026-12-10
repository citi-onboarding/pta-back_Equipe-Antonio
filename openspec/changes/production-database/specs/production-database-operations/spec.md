## ADDED Requirements

### Requirement: Controlled database rollout

The operation guide SHALL direct an operator to prepare the separate production project in the region that ADR-0005 specifies (`us-east-1`) with Data API disabled, mandatory verified SSL and the session pooler, and to verify the target before each production write.

#### Scenario: Project in another region

- **WHEN** the production project is not in the approved region
- **THEN** the operator stops before any write and recreates the empty project in the approved region

#### Scenario: Migrations are released

- **WHEN** an operator applies released migrations
- **THEN** a successful backup precedes the write and the applied migration set is verified

#### Scenario: Migration state before the first write

- **WHEN** the operator checks the migration state before the first migration
- **THEN** an unapplied migration is told apart from a connection or certificate error, and nothing is written

#### Scenario: Backup fails

- **WHEN** a required backup fails
- **THEN** the corresponding database write is not performed

### Requirement: Recoverable ERP synchronization

The guide SHALL use the existing ERP synchronization, require a backup before each write, coordinate one real-key round at a time, respect cooldown and report the observed result without exposing personal data or secrets.

#### Scenario: Synchronization is interrupted

- **WHEN** a synchronization is interrupted
- **THEN** the operator takes another backup and resumes sequentially according to the existing synchronization guide

#### Scenario: Cooldown is active

- **WHEN** a cooldown is active for the shared ERP key
- **THEN** the operator waits until it ends before another real-key invocation

#### Scenario: Restore rehearsal

- **WHEN** a backup is restored into a clean isolated local database
- **THEN** the migration and account counts match the source snapshot

### Requirement: Ordered rollout

The guide SHALL direct the operator to apply the migrations, check that no test account exists, run the ERP synchronization until it completes and only then provision accounts, because the account check needs the synchronized customers.

#### Scenario: Accounts before synchronization

- **WHEN** the operator provisions seller accounts before the first synchronization
- **THEN** the command refuses and the guide tells the operator to synchronize first

#### Scenario: Test account found

- **WHEN** the check finds a test account in the target database
- **THEN** the operator stops and no other step is run

### Requirement: Connection variant per step

The guarded operation SHALL select the connection variant that each step requires, the migration tool's for migrations and the application's for the other steps, SHALL leave the previous connection setting as it found it after every step, including after a failure, and MUST keep every target check it already had.

#### Scenario: Variant chosen by the step

- **WHEN** the operator runs a migration step and then a provisioning step
- **THEN** each step runs with its own connection variant and the operator does not switch them by hand

#### Scenario: A step fails

- **WHEN** a step fails after the connection setting was changed
- **THEN** the previous connection setting is back in place

### Requirement: Guarded restoration

The guide SHALL provide a production restoration step that runs through the same guarded operation and the same target checks. It MUST require an explicit restore confirmation and a dump file that exists in the private directory, ends in `.dump` and passes the archive listing, SHALL take a fresh backup of the current state first, and SHALL take the target from the verified native connection settings.

#### Scenario: Restore without the restore confirmation

- **WHEN** the restore step is invoked without the restore confirmation
- **THEN** nothing is backed up or restored

#### Scenario: Dump outside the private directory

- **WHEN** the dump file is outside the private directory, does not end in `.dump` or fails the archive listing
- **THEN** nothing is backed up or restored

#### Scenario: Restore after a failed step

- **WHEN** the operator restores the dump taken before a failed step
- **THEN** the migration and account counts return to the values before that step

### Requirement: Failure handling

The guide SHALL list, for each step, the symptom, the action, when to restore production and whom to call, and SHALL tell the operator to stop and register only counts when in doubt.

#### Scenario: Synchronization interrupted

- **WHEN** the synchronization reports an interruption
- **THEN** the guide tells the operator to wait for the cooldown and run it again without restoring

#### Scenario: Migration failed

- **WHEN** a migration fails
- **THEN** the guide tells the operator to restore the dump taken before it instead of retrying blindly

### Requirement: Seller exception

The guide SHALL direct the operator to run the provisioning without the seller option first, to use the option only when Antonio confirmed every line that the refusal lists, and to compare the count that the command reports with the number of listed lines.

#### Scenario: A listed line may be a typing error

- **WHEN** a line that the refusal lists may be a typing error
- **THEN** the operator fixes the file and runs the provisioning again without the option

### Requirement: Local sign-in check

The guide SHALL check the sign-in and the portfolio of one real seller through the application run on the operator's machine against the verified target. The application MUST listen only on the local address and start without the ERP key. The guide SHALL tell the operator that the sign-in writes one session row, and MUST NOT place a password on a command line.

#### Scenario: Seller portfolio

- **WHEN** a real seller signs in through the check
- **THEN** a customer of that seller answers 200, a customer of another seller answers 404 and no session row remains

### Requirement: Close out private material

The guide SHALL end with a step that deletes the credential files, the account and seller lists, the application logs and the password file from the private directory, leaves each archive to Antonio's decision, clears the secrets from the session and checks the directory.

#### Scenario: Rollout accepted

- **WHEN** Antonio accepts the rollout and the credentials were delivered
- **THEN** the private directory holds nothing, or only the archives that Antonio approved moving to private storage
