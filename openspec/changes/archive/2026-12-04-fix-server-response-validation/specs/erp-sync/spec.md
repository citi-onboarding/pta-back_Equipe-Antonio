## ADDED Requirements

### Requirement: Invalid server-generated synchronization responses

The API SHALL treat a server-generated synchronization response that violates its response contract as an internal error. It SHALL answer with generic 500 Problem Details and record a request-correlated error without a response body, credential, or validation detail.

#### Scenario: Malformed round result

- **WHEN** an authorized synchronization trigger produces a response with an invalid result field
- **THEN** the API returns generic 500 Problem Details and logs a fixed response-schema error with request context, without logging the scheduler secret

#### Scenario: Malformed status result

- **WHEN** an authenticated freshness request produces a response with an invalid status field
- **THEN** the API returns generic 500 Problem Details and logs a fixed response-schema error with request context

#### Scenario: Malformed run history

- **WHEN** an administrator requests run history and a stored run produces an invalid response field
- **THEN** the API returns generic 500 Problem Details and logs a fixed response-schema error with request context, without logging the stored record

#### Scenario: Invalid history paging remains a client error

- **WHEN** an administrator requests run history with `page=abc`
- **THEN** the API returns 400 Problem Details without reading runs
