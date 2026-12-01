## ADDED Requirements

### Requirement: Complete account preflight

The provisioning command SHALL validate the complete CSV before writing accounts. Each record MUST have a valid email and role, an exact nonblank seller code for SELLER, and an empty seller code for other roles. Seed emails and duplicate normalized emails SHALL be rejected.

#### Scenario: Invalid record follows a valid record

- **WHEN** any CSV record is malformed, duplicated, a seed email, or violates its role's seller-code rule
- **THEN** the command fails without creating accounts or a credential file

#### Scenario: Database target does not identify the actual host

- **WHEN** the database URL has no explicit host or database, or a query option overrides its host or port
- **THEN** the command fails before connecting to a database

#### Scenario: Quoted CSV values

- **WHEN** a valid CSV contains quoted values, a UTF-8 BOM, or CRLF line endings
- **THEN** its records are parsed and validated correctly

### Requirement: Private repeatable provisioning

The command SHALL create only missing accounts with normalized emails, exact seller codes, distinct random 20-character passwords and verifiable password hashes. It SHALL preserve existing users and credentials and publish new credentials only in a new private ignored file.

#### Scenario: Valid accounts are provisioned

- **WHEN** valid new accounts are provisioned
- **THEN** each account can authenticate using its own password from the private file and has the specified role and seller code

#### Scenario: Input is run again

- **WHEN** the same input is provisioned again
- **THEN** zero users are created, existing credentials and attributes remain unchanged, and prior credential files are preserved

#### Scenario: Production confirmation is absent

- **WHEN** production provisioning is invoked without --confirm-production
- **THEN** the command fails before database writes

#### Scenario: Output or database fails

- **WHEN** an output or database failure occurs during provisioning
- **THEN** existing files and users are preserved and no committed new user is left without recoverable private credentials

#### Scenario: Private output cannot be prepared

- **WHEN** a private credential file cannot be created exclusively or its access cannot be restricted
- **THEN** the command fails before creating any account and preserves existing files

#### Scenario: Confirmed transaction rollback

- **WHEN** a database write fails and rollback is confirmed
- **THEN** no new account remains and the private staged credentials are removed

#### Scenario: Commit outcome is uncertain

- **WHEN** the command cannot determine whether the transaction committed
- **THEN** it retains the protected staged credentials and reports that reconciliation is required before retrying

#### Scenario: Private credentials on Windows

- **WHEN** a credential file is created on Windows
- **THEN** its access control restricts it to the authorized operator and required system principals before account creation

#### Scenario: Sensitive output

- **WHEN** provisioning succeeds or fails
- **THEN** generated passwords, user records and connection credentials do not appear in terminal output, logs or sync_runs

#### Scenario: Concurrent provisioning

- **WHEN** two invocations attempt to create the same email concurrently
- **THEN** at most one account is created and only its valid credential is delivered
