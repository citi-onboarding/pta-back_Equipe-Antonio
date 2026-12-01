## ADDED Requirements

### Requirement: Controlled database rollout

The operation guide SHALL direct an operator to prepare the separate production project with Data API disabled, mandatory verified SSL and the session pooler, and to verify the target before each production write.

#### Scenario: Migrations are released

- **WHEN** an operator applies released migrations
- **THEN** a successful backup precedes the write and the applied migration set is verified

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
