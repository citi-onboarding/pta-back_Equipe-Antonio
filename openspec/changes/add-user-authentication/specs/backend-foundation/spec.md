## MODIFIED Requirements

### Requirement: Safe observability

The service SHALL emit structured request logs without request bodies or URL query strings and redact credentials.

#### Scenario: Credentials are logged accidentally

- **WHEN** a structured log includes a password, token, authorization header, or cookie
- **THEN** the value is replaced with `[REDACTED]`

#### Scenario: A request includes a query string

- **WHEN** the service logs an HTTP request that contains a URL query string
- **THEN** the logged URL contains only the path and excludes all query parameter names and values
