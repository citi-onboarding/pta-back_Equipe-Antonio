## ADDED Requirements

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
