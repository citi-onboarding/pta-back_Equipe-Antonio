# Backend Foundation Specification

## Purpose

Define the reusable operational, contract, observability, and initialization behavior every backend created from this template inherits.

## Requirements

### Requirement: Operational health

The service SHALL expose liveness independently from dependencies and readiness based on a real PostgreSQL query.

#### Scenario: Process is alive

- **WHEN** a client requests `GET /health/live`
- **THEN** the service responds with status `200` and `{ "status": "ok" }`

#### Scenario: Database is unavailable

- **WHEN** PostgreSQL cannot answer the readiness query
- **THEN** `GET /health/ready` responds with status `503`

### Requirement: Executable HTTP contract

The service SHALL validate requests and responses with Zod schemas that also generate the OpenAPI 3.1 contract. A request body that cannot be read SHALL be answered as a client error with RFC 9457 Problem Details and a fixed detail that repeats no part of the body: status `400` when it is not valid JSON, `413` when it is above the size limit and `415` when its charset or content encoding is not supported. The service SHALL NOT inflate a compressed request body: every content encoding other than `identity` SHALL be unsupported.

#### Scenario: Request violates the contract

- **WHEN** a request body, parameter, or query is invalid
- **THEN** the service responds with RFC 9457 Problem Details and status `400`

#### Scenario: Request body is not valid JSON

- **WHEN** a client sends a body with a JSON content type that is not valid JSON, for example a login body cut in the middle
- **THEN** the service responds with status `400` and Problem Details with a fixed detail, and the answer does not contain any part of the body

#### Scenario: Request body is too large or unsupported

- **WHEN** a client sends a body above the size limit, or with a charset or content encoding that the service does not support
- **THEN** the service responds with status `413` or `415`, with Problem Details and a fixed detail, never `500`

#### Scenario: Request body is compressed

- **WHEN** a client sends a JSON body with the content encoding `gzip`, `deflate` or `br`, whether the compressed data is valid, corrupted or followed by extra bytes
- **THEN** the service responds with status `415` and the fixed detail of an unsupported content encoding, without decompressing the body and without an error log
- **AND** a JSON body without a content encoding, or with `identity`, is still read

### Requirement: Request limit per client

Outside the test environment, the service SHALL count every request of a client against a limit of 100 requests per minute before it reads the request body, so that a body that cannot be read also counts, and SHALL answer `429` to the requests beyond the limit.

#### Scenario: An unreadable body after the limit is spent

- **WHEN** a client that has already sent 100 requests in the minute sends a body that is not valid JSON, or a compressed body
- **THEN** the service responds with status `429`, not `400` or `415`

#### Scenario: Unreadable bodies spend the limit

- **WHEN** a client sends 100 bodies that are not valid JSON within one minute
- **THEN** each one is answered `400`, and the next request of that client is answered `429`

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

### Requirement: Removable example

The template SHALL demonstrate a complete database-backed module and remove it safely during initialization.

#### Scenario: Project is initialized

- **WHEN** a consumer runs the initializer with a valid project name
- **THEN** project metadata is updated and the example module and its migration are removed only after every expected marker is validated

### Requirement: API documentation outside production

The service SHALL serve the generated OpenAPI contract at `GET /openapi.json` and the interactive documentation at `GET /docs` only when it does not run in production. In production, both paths MUST answer like any unknown path: status `404` with RFC 9457 Problem Details, without the contract or the documentation page. No setting SHALL reopen them in production.

#### Scenario: Contract is requested in production

- **WHEN** the service runs with `NODE_ENV=production` and a client requests `GET /openapi.json`
- **THEN** the service responds with status `404` and Problem Details, and the body does not contain the OpenAPI contract

#### Scenario: Documentation is requested in production

- **WHEN** the service runs with `NODE_ENV=production` and a client requests `GET /docs/`
- **THEN** the service responds with status `404` and Problem Details, and the body does not contain the documentation page

#### Scenario: Contract is requested outside production

- **WHEN** the service runs with `NODE_ENV=development` or `NODE_ENV=test` and a client requests `GET /openapi.json`
- **THEN** the service responds with status `200` and the OpenAPI 3.1 contract

#### Scenario: Documentation is requested outside production

- **WHEN** the service runs with `NODE_ENV=development` or `NODE_ENV=test` and a client requests `GET /docs/`
- **THEN** the service responds with status `200` and the documentation page

#### Scenario: Business routes in production

- **WHEN** the service runs with `NODE_ENV=production`
- **THEN** `GET /health/live` responds with status `200`, and an anonymous request to `GET /api/v1/auth/me` still responds with status `401`

### Requirement: Trusted proxy configuration

The service SHALL derive the client address from forwarding headers only when `TRUST_PROXY_HOPS` configures a positive number of trusted proxy hops. `TRUST_PROXY_HOPS` SHALL accept only non-negative integers. It SHALL default to zero in development and test, and startup SHALL reject a production configuration that omits it or leaves it empty.

#### Scenario: Forwarding headers without a trusted proxy

- **WHEN** `TRUST_PROXY_HOPS` is zero and a request supplies `X-Forwarded-For`
- **THEN** the service uses the connection address as the client address

#### Scenario: Forwarding headers through a trusted proxy

- **WHEN** `TRUST_PROXY_HOPS` is one and the trusted proxy supplies `X-Forwarded-For`
- **THEN** the service uses the forwarded client address

#### Scenario: Invalid proxy hop count

- **WHEN** the service starts with a negative, fractional, or non-numeric `TRUST_PROXY_HOPS`
- **THEN** startup rejects the configuration

#### Scenario: Production without a proxy hop count

- **WHEN** the service starts with `NODE_ENV=production` and `TRUST_PROXY_HOPS` is absent or empty
- **THEN** startup rejects the configuration with an error that names `TRUST_PROXY_HOPS`

#### Scenario: Explicit proxy hop count in production

- **WHEN** the service starts with `NODE_ENV=production` and `TRUST_PROXY_HOPS` is `0` or `1`
- **THEN** startup accepts the configuration and uses that hop count

#### Scenario: Proxy hop count outside production

- **WHEN** the service starts with `NODE_ENV` set to `development` or `test` and `TRUST_PROXY_HOPS` is absent
- **THEN** the service uses zero trusted proxy hops
