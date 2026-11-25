## MODIFIED Requirements

### Requirement: Safe observability

The service SHALL emit structured request logs without request bodies or URL query strings and redact credentials.

#### Scenario: Credentials are logged accidentally

- **WHEN** a structured log includes a password, token, authorization header, or cookie
- **THEN** the value is replaced with `[REDACTED]`

#### Scenario: A request includes a query string

- **WHEN** the service logs an HTTP request that contains a URL query string
- **THEN** the logged URL contains only the path and excludes all query parameter names and values

## ADDED Requirements

### Requirement: Trusted proxy configuration

The service SHALL derive the client address from forwarding headers only when `TRUST_PROXY_HOPS` configures a positive number of trusted proxy hops. `TRUST_PROXY_HOPS` SHALL default to zero and SHALL accept only non-negative integers.

#### Scenario: Forwarding headers without a trusted proxy

- **WHEN** `TRUST_PROXY_HOPS` is zero and a request supplies `X-Forwarded-For`
- **THEN** the service uses the connection address as the client address

#### Scenario: Forwarding headers through a trusted proxy

- **WHEN** `TRUST_PROXY_HOPS` is one and the trusted proxy supplies `X-Forwarded-For`
- **THEN** the service uses the forwarded client address

#### Scenario: Invalid proxy hop count

- **WHEN** the service starts with a negative, fractional, or non-numeric `TRUST_PROXY_HOPS`
- **THEN** startup rejects the configuration
