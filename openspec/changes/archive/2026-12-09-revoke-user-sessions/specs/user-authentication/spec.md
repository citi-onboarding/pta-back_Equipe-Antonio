## ADDED Requirements

### Requirement: An operator revokes every session of a user

A local command that receives an email SHALL revoke every session of the user with that email, matched case-insensitively, and SHALL keep the sessions of other users. It SHALL print neither tokens nor emails.

#### Scenario: Revoke a user with sessions

- **WHEN** the command runs with the email of a user who has two live sessions
- **THEN** both tokens return `401`, the sessions of other users stay live, and the command reports two revoked sessions and exits with success

#### Scenario: User without sessions

- **WHEN** the command runs with the email of a user who has no session
- **THEN** it reports zero revoked sessions and exits with success

#### Scenario: Unknown email

- **WHEN** the command runs with an email that no user has
- **THEN** it says that no user has that email, revokes nothing and exits with failure

#### Scenario: Missing or invalid argument

- **WHEN** the command runs without exactly one valid email
- **THEN** it prints how to use it and exits with failure

#### Scenario: Database failure

- **WHEN** the database cannot be reached
- **THEN** it prints a fixed message without internal details and exits with failure
