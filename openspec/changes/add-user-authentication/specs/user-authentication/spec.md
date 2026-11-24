## Purpose

Give DistriLux portal and mobile users a shared sign-in contract with revocable sessions and server-enforced access by role.

## ADDED Requirements

### Requirement: Credential-based sign-in

`POST /api/v1/auth/login` SHALL accept a JSON object with a valid `email` and non-empty `password`. User email identifiers SHALL be unique and matched case-insensitively. Passwords SHALL be verified against salted hashes and SHALL never be persisted or returned in plaintext.

#### Scenario: Valid credentials

- **WHEN** a user supplies the correct password for a registered email
- **THEN** the API returns `200` with `{ token, user: { id, email, role } }` and the token identifies a new session

#### Scenario: Invalid credentials

- **WHEN** the request is valid but the email is unknown or the password is incorrect
- **THEN** the API returns the same `401` Problem Details status, title, type, and detail in both cases, with the required product message `E-mail ou senha incorretos` as the detail

#### Scenario: Invalid request body

- **WHEN** the login request omits a required field or supplies an invalid email or password value
- **THEN** the API returns `400` Problem Details

### Requirement: Session lifetime and current identity

Protected routes SHALL use `Authorization: Bearer <token>`. The session SHALL expire when elapsed idle time reaches `SESSION_TTL_HOURS`, which defaults to eight hours. An accepted request that uses a live session SHALL renew its idle deadline.

#### Scenario: Current user for an active session

- **WHEN** a user calls `GET /api/v1/auth/me` with a live session token
- **THEN** the API returns `200` with the current `{ id, email, role }` and renews the idle deadline

#### Scenario: Activity renews the idle deadline

- **WHEN** a user makes an accepted authenticated request before the deadline and returns after the previous deadline but before the renewed deadline
- **THEN** the session is still accepted

#### Scenario: Session reaches its idle deadline

- **WHEN** a request presents a token at or after its idle deadline
- **THEN** the API returns `401` Problem Details without renewing the session

#### Scenario: Authentication is absent or invalid

- **WHEN** a protected route receives a missing, malformed, or unknown bearer token
- **THEN** the API returns `401` Problem Details

#### Scenario: Configured idle window

- **WHEN** the API starts without `SESSION_TTL_HOURS` or with a valid positive integer override
- **THEN** it applies eight hours by default or the configured number of hours, respectively

#### Scenario: Invalid idle window

- **WHEN** the API starts with an invalid `SESSION_TTL_HOURS` value
- **THEN** startup rejects the invalid configuration

### Requirement: Sign-out revokes the current session

`POST /api/v1/auth/logout` SHALL revoke the session identified by the supplied bearer token.

#### Scenario: Sign-out succeeds

- **WHEN** a user signs out with a live token
- **THEN** the API returns `204` without a body, subsequent use of that token returns `401`, and other live sessions for that user remain usable

### Requirement: Server-side role restrictions

The server SHALL authorize every protected route against its allowed roles. The supported roles are `SELLER`, `MANAGER`, `FINANCE`, and `ADMIN`. Current-user and sign-out operations SHALL accept every supported role with a live session.

#### Scenario: Role is denied

- **WHEN** a seller with a live session calls a manager-only route
- **THEN** the API returns `403` Problem Details and does not execute the protected operation

#### Scenario: Role is allowed

- **WHEN** a manager with a live session calls a manager-only route
- **THEN** the server allows the protected operation to run

#### Scenario: Role changes after sign-in

- **WHEN** a user's role changes after sign-in and the user calls a protected route
- **THEN** the server makes its access decision using the current stored role
