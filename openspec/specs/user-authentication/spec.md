# user-authentication Specification

## Purpose

Give DistriLux portal and mobile users a shared sign-in contract with revocable sessions, protection against repeated sign-in attempts, and server-enforced access by role.

## Requirements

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

### Requirement: Sign-in attempt throttling

The API SHALL count sign-in attempts that do not succeed, per normalized email and per client address, within a fifteen-minute window that starts at the first counted attempt. An attempt SHALL be rejected with `429` when it would be the sixth counted attempt for the same email or the twenty-first counted attempt from the same client address within the window, even when the credentials are correct, and the API SHALL NOT create a session for a rejected attempt. A successful sign-in SHALL clear the count for its email and SHALL NOT count against its client address. The throttling response SHALL be identical for registered and unknown emails. Stored throttling state SHALL NOT contain an email or a client address in plaintext and SHALL be removed after its window ends.

#### Scenario: Repeated failures for one email

- **WHEN** five sign-in attempts for the same email fail within fifteen minutes and a sixth attempt is made with the correct password
- **THEN** the API returns `429` Problem Details with the required product message `Muitas tentativas. Tente novamente em alguns minutos.` as the detail and a `Retry-After` header in whole seconds, and no session is created

#### Scenario: Unknown email is throttled identically

- **WHEN** an unknown email and a registered email each reach the attempt limit
- **THEN** both receive the same `429` status, title, type, and detail

#### Scenario: Email case does not bypass the limit

- **WHEN** failed attempts use the same email with different letter case
- **THEN** they count toward the same limit

#### Scenario: Successful sign-in clears the email count

- **WHEN** four attempts for an email fail, the next attempt succeeds, and four more attempts fail within the window
- **THEN** none of those attempts is throttled

#### Scenario: Repeated failures from one client address

- **WHEN** twenty sign-in attempts from the same client address fail within fifteen minutes using different emails
- **THEN** the next attempt from that address returns `429`, while an attempt from another address is evaluated normally

#### Scenario: The window ends

- **WHEN** fifteen minutes have passed since the first counted attempt of a throttled email or address
- **THEN** the next sign-in attempt is evaluated normally

#### Scenario: Concurrent attempts

- **WHEN** ten failed attempts for the same email arrive concurrently
- **THEN** all ten are counted and exactly five of them return `429`

#### Scenario: Concurrent attempts from one client address

- **WHEN** twenty sign-in attempts from the same client address arrive concurrently, using a mix of registered and unknown emails
- **THEN** each attempt returns `200`, `401`, or `429`, and none returns a server error

#### Scenario: Throttling state is minimized

- **WHEN** the API stores throttling state
- **THEN** the stored state contains neither the email nor the client address in plaintext, and state whose window has ended is removed by a later sign-in attempt

#### Scenario: Throttling is logged safely

- **WHEN** a sign-in attempt is throttled
- **THEN** the API emits a warning log that identifies whether the email or the address limit applied and contains neither the email, the password, nor the client address

### Requirement: Session lifetime and current identity

Protected routes SHALL use `Authorization: Bearer <token>`. The session SHALL expire when elapsed idle time reaches `SESSION_TTL_HOURS`, which defaults to two hours. Every request that presents a live session to a protected route SHALL renew its idle deadline, including a request later denied by role. A session SHALL stop being accepted when its user is deleted.

#### Scenario: Current user for an active session

- **WHEN** a user calls `GET /api/v1/auth/me` with a live session token
- **THEN** the API returns `200` with the current `{ id, email, role }` and renews the idle deadline

#### Scenario: Activity on a protected route renews the idle deadline

- **WHEN** a user calls a protected route with a live session before the deadline and returns after the previous deadline but before the renewed deadline
- **THEN** the session is still accepted

#### Scenario: Session reaches its idle deadline

- **WHEN** a request presents a token at or after its idle deadline
- **THEN** the API returns `401` Problem Details without renewing the session

#### Scenario: Authentication is absent or invalid

- **WHEN** a protected route receives a missing, malformed, or unknown bearer token
- **THEN** the API returns `401` Problem Details

#### Scenario: Deleted user

- **WHEN** the user of a live session is deleted and the token is presented again
- **THEN** the API returns `401` Problem Details

#### Scenario: Configured idle window

- **WHEN** the API starts without `SESSION_TTL_HOURS` or with a valid positive integer override
- **THEN** it applies two hours by default or the configured number of hours, respectively

#### Scenario: Invalid idle window

- **WHEN** the API starts with an invalid `SESSION_TTL_HOURS` value
- **THEN** startup rejects the invalid configuration

### Requirement: Sign-out revokes the current session

`POST /api/v1/auth/logout` SHALL revoke the session identified by the supplied bearer token. A sign-out without a live session SHALL return `401`.

#### Scenario: Sign-out succeeds

- **WHEN** a user signs out with a live token
- **THEN** the API returns `204` without a body, subsequent use of that token returns `401`, and other live sessions for that user remain usable

#### Scenario: Sign-out with an expired session

- **WHEN** a user signs out with a token whose session reached its idle deadline
- **THEN** the API returns `401` Problem Details

### Requirement: Server-side role restrictions

Every API request under `/api/v1` other than sign-in SHALL require a live session, including a request whose path matches no operation. The server SHALL authorize every protected operation against its allowed roles using the role currently stored for the user. The supported roles are `SELLER`, `MANAGER`, `FINANCE`, and `ADMIN`. Current-user and sign-out operations SHALL accept every supported role with a live session. Liveness, readiness, and API documentation routes SHALL remain public, and cross-origin preflight requests from allowed origins SHALL succeed without a session.

#### Scenario: Role is denied

- **WHEN** a seller with a live session calls a manager-only route
- **THEN** the API returns `403` Problem Details and does not execute the protected operation

#### Scenario: Role is allowed

- **WHEN** a manager with a live session calls a manager-only route
- **THEN** the server allows the protected operation to run

#### Scenario: Role changes after sign-in

- **WHEN** a user's role changes after sign-in and the user calls a protected route
- **THEN** the server makes its access decision using the current stored role

#### Scenario: Role is removed after sign-in

- **WHEN** a manager with a live session is changed to a seller and calls a manager-only route
- **THEN** the API returns `403` Problem Details without requiring a new sign-in

#### Scenario: API routes require a session by default

- **WHEN** a request without a valid bearer token reaches a path under `/api/v1` other than sign-in, including a path that matches no operation
- **THEN** the API returns `401` Problem Details

#### Scenario: Authenticated request to an unknown path

- **WHEN** a request with a live session reaches a path under `/api/v1` that matches no operation
- **THEN** the API returns `404` Problem Details

#### Scenario: Public operational routes

- **WHEN** a client without a session requests the liveness, readiness, OpenAPI document, or API documentation routes
- **THEN** the API serves them without requiring authentication

#### Scenario: Cross-origin preflight

- **WHEN** a browser from an allowed origin sends a preflight request for a protected operation that asks to send the `Authorization` header
- **THEN** the API answers the preflight successfully and allows the `Authorization` header without requiring a session

### Requirement: Invalid server-generated authentication responses

The API SHALL treat a server-generated authentication response that violates its response contract as an internal error. It SHALL answer with generic 500 Problem Details and record a request-correlated error without a response body, token, email, password, or validation detail.

#### Scenario: Malformed login response

- **WHEN** a successful sign-in produces a response missing a required user field
- **THEN** the API returns generic 500 Problem Details and logs a fixed response-schema error with request context, without logging the token or email

#### Scenario: Malformed current-user response

- **WHEN** an authenticated request for the current user produces a response missing a required user field
- **THEN** the API returns generic 500 Problem Details and logs a fixed response-schema error with request context, without logging the email

#### Scenario: Invalid login input remains a client error

- **WHEN** a sign-in request has an invalid email or missing password
- **THEN** the API returns 400 Problem Details and does not invoke sign-in

### Requirement: API responses are not cached

Every response under `/api/v1` SHALL carry `Cache-Control: no-store`, including refusals and errors.

#### Scenario: Successful responses

- **WHEN** a user signs in, reads the current user, or calls a private route
- **THEN** the response carries `Cache-Control: no-store`

#### Scenario: Refused requests

- **WHEN** the API refuses a request under `/api/v1` with `400`, `401`, or `429`
- **THEN** the response carries `Cache-Control: no-store`

#### Scenario: Server error

- **WHEN** a request under `/api/v1` ends in a `500`
- **THEN** the response carries `Cache-Control: no-store`

#### Scenario: Routes outside the API

- **WHEN** a client calls the liveness route
- **THEN** the response carries no `Cache-Control` header added by this rule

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
