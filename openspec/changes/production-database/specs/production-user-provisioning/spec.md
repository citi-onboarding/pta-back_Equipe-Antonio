## ADDED Requirements

### Requirement: Complete account preflight

The provisioning command SHALL validate the complete CSV before writing accounts. It SHALL remove surrounding whitespace from the email and the seller code before validating and storing them. Each record MUST have a valid email and role, a nonblank seller code for SELLER, and an empty seller code for other roles. Seed emails and duplicate normalized emails SHALL be rejected.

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

### Requirement: Clean text fields

The command SHALL store the seller code without surrounding whitespace and with no other change. It MUST reject any field that contains the Unicode replacement character or a control character, because they show that the file was saved in the wrong encoding or is damaged. It MUST NOT apply Unicode normalization, because the ERP synchronization stores the seller exactly as received and both values must keep matching exactly.

#### Scenario: Seller code with surrounding spaces

- **WHEN** a SELLER record has a seller code with leading or trailing spaces
- **THEN** the account is stored with the seller code without those spaces, and that seller can read the customers of that exact ERP seller

#### Scenario: Email with surrounding spaces

- **WHEN** a record has an email with leading or trailing spaces
- **THEN** the account is stored with the trimmed lowercase email

#### Scenario: File saved in the wrong encoding

- **WHEN** any field contains the Unicode replacement character
- **THEN** the command fails without creating accounts or a credential file and tells the operator to save the file as CSV UTF-8

#### Scenario: Control character in a field

- **WHEN** any field contains a control character
- **THEN** the command fails without creating accounts or a credential file

#### Scenario: Seller code is not normalized

- **WHEN** a seller code is written with decomposed accents and a stored customer has the same decomposed seller
- **THEN** the account stores the code exactly as written, and a stored customer with only the composed form does not satisfy the check

### Requirement: Seller codes match synchronized customers

Before creating any SELLER account, the command SHALL check, in the target database and in the same transaction that creates the accounts, that the seller code of every new SELLER equals the seller of at least one stored customer, comparing exactly. Accounts that already exist SHALL NOT be checked again, and a run with no new SELLER account SHALL NOT depend on stored customers. When no customer is stored, the command MUST fail even with the explicit option that allows sellers without customers. That option SHALL relax only the per-seller check and SHALL NOT replace the production confirmation.

#### Scenario: Seller code not found in customers

- **WHEN** the seller code of a new SELLER is not the seller of any stored customer
- **THEN** the command fails without creating accounts or a credential file, and its message names the line numbers and not the values

#### Scenario: Seller without customers is explicitly allowed

- **WHEN** the same input is provisioned with the option that allows sellers without customers
- **THEN** the accounts are created and the output reports how many sellers have no customers

#### Scenario: No customers in the database

- **WHEN** no customer is stored in the target database and a new SELLER account is requested
- **THEN** the command fails with an instruction to run the ERP synchronization first, even with the option

#### Scenario: Accounts that already exist

- **WHEN** a run repeats only accounts that already exist and no customer is stored
- **THEN** the command creates zero accounts and succeeds

#### Scenario: The option does not replace the confirmation

- **WHEN** the option is given in production without the production confirmation
- **THEN** the command fails before connecting to the database

### Requirement: No test accounts in the target database

In the same transaction, before creating accounts and even when no new account would be created, the command SHALL count the seed emails in the target database, ignoring letter case, and MUST refuse to continue when the count is above zero.

#### Scenario: Seed account already in the database

- **WHEN** a seed account exists in the target database
- **THEN** the command fails with the message "Test seed accounts exist in the target database." and creates no account or credential file

### Requirement: Actionable input errors

The command SHALL report each input problem with the physical line number of the file, where the header is line 1, and a fixed message, and nothing else. It SHALL report every record problem it can find in one run, up to 20 lines, then report how many more there are and end with the total. Problems that stop the command at once SHALL be reported alone. Output and logs MUST NOT contain emails, seller codes, passwords, other cell values, the database user, the database password or the connection string. The only part of the connection shown is the host, once, in the line `Database host:` on the standard output, so that the operator can confirm the target before anything is written.

#### Scenario: Several invalid records

- **WHEN** several records are invalid
- **THEN** the command reports one line per problem, with the line number and the problem, ends with the total number of errors, and writes nothing

#### Scenario: More than 20 problems

- **WHEN** the input has more than 20 problems
- **THEN** the command reports the first 20 and how many more there are

#### Scenario: Semicolon separators

- **WHEN** the header uses semicolons, as a spreadsheet saved for a Portuguese locale does
- **THEN** the command fails on line 1 and tells the operator to save the file as CSV UTF-8 with commas

#### Scenario: Error output holds no data

- **WHEN** the command fails for any input or database reason
- **THEN** neither the standard output nor the error output contains an email or seller code from the file, nor the user or password of the connection, and the host appears only in the `Database host:` line of the standard output

#### Scenario: Database cannot be reached

- **WHEN** the database refuses or cannot receive the connection
- **THEN** the command reports only an error code, or that the database is unavailable when no safe code exists

### Requirement: Blank lines

The command SHALL ignore completely empty lines, including the one at the end of the file, and SHALL keep counting them in line numbers.

#### Scenario: Empty lines around the records

- **WHEN** the file has an empty line between records and at the end
- **THEN** the accounts are created and an error after the empty line reports its physical line number

### Requirement: Command options

The command SHALL accept the production confirmation option and the option that allows sellers without customers after the file path, in any order and each at most once, and MUST reject any other argument.

#### Scenario: Both options

- **WHEN** both options are given in either order
- **THEN** the command accepts them

#### Scenario: Repeated or unknown option

- **WHEN** an option is repeated or an unknown argument is given
- **THEN** the command fails before connecting to the database
