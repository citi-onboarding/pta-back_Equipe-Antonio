# test-user-provisioning Specification

## Purpose

Provision repeatable sign-in accounts for the DistriLux test and demo databases
so the team can exercise each portal role.

## Requirements

### Requirement: Repeatable test account provisioning

The seed command SHALL provision one test account each for `SELLER`, `MANAGER`,
`FINANCE`, and `ADMIN`, using lowercase email to identify existing accounts.
Running the command again SHALL preserve existing account IDs, roles, and
credentials.

#### Scenario: Seed an empty database

- **WHEN** an operator runs `pnpm db:seed` with a valid password against a migrated database with no test accounts
- **THEN** four users are created, one per supported role, and `vendedor.teste@distrilux.com` is the seller

#### Scenario: Seed a database again

- **WHEN** an operator runs the seed again for accounts that already exist
- **THEN** their user records and credentials are preserved and their emails still identify one account each

#### Scenario: Seed an account with mixed-case email input

- **WHEN** the account list contains a mixed-case email and the seed creates that account
- **THEN** the stored email is lowercase and the account accepts the mixed-case email at sign-in

### Requirement: Environment-supplied test credentials

The seed SHALL require a `SEED_DEFAULT_PASSWORD` with at least 16 non-blank
characters and persist only salted hashes that the existing sign-in flow can
verify.

#### Scenario: Sign in with the configured password

- **WHEN** a newly seeded user supplies the configured password
- **THEN** sign-in succeeds with the assigned role and each new account stores a distinct salted scrypt hash

#### Scenario: Password is missing, blank, or too short

- **WHEN** an operator runs the seed with `SEED_DEFAULT_PASSWORD` unset, blank, or shorter than 16 non-blank characters
- **THEN** the command fails without creating any test accounts and identifies the missing configuration by name

### Requirement: Demo seller portfolio assignment

The newly seeded test seller SHALL have an ERP seller code that matches at least
one customer assignment in the ERP. The other test roles SHALL have no seller code.

#### Scenario: Read the seeded portfolio assignment

- **WHEN** the seed creates the four accounts for the first time
- **THEN** the seller account stores the confirmed ERP seller code and the other three accounts have no seller code
