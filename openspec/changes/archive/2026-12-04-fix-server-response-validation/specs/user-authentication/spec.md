## ADDED Requirements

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
