## MODIFIED Requirements

### Requirement: Executable HTTP contract

The service SHALL validate requests and responses with Zod schemas that also generate the OpenAPI 3.1 contract. A request body that cannot be read SHALL be answered as a client error with RFC 9457 Problem Details and a fixed detail that repeats no part of the body: status `400` when it is not valid JSON, `413` when it is above the size limit and `415` when its charset or content encoding is not supported.

#### Scenario: Request violates the contract

- **WHEN** a request body, parameter, or query is invalid
- **THEN** the service responds with RFC 9457 Problem Details and status `400`

#### Scenario: Request body is not valid JSON

- **WHEN** a client sends a body with a JSON content type that is not valid JSON, for example a login body cut in the middle
- **THEN** the service responds with status `400` and Problem Details with a fixed detail, and the answer does not contain any part of the body

#### Scenario: Request body is too large or unsupported

- **WHEN** a client sends a body above the size limit, or with a charset or content encoding that the service does not support
- **THEN** the service responds with status `413` or `415`, with Problem Details and a fixed detail, never `500`

### Requirement: Safe observability

The service SHALL emit structured request logs without request bodies or URL query strings and redact credentials. A request body that cannot be read SHALL never be written to the logs, in whole or in part.

#### Scenario: Credentials are logged accidentally

- **WHEN** a structured log includes a password, token, authorization header, or cookie
- **THEN** the value is replaced with `[REDACTED]`

#### Scenario: A request includes a query string

- **WHEN** the service logs an HTTP request that contains a URL query string
- **THEN** the logged URL contains only the path and excludes all query parameter names and values

#### Scenario: An unreadable request body is not logged

- **WHEN** a client sends a login body that is not valid JSON and contains a password
- **THEN** no log line contains the password, the e-mail or any other part of the body
