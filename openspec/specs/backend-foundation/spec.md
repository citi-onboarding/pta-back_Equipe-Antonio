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

The service SHALL validate requests and responses with Zod schemas that also generate the OpenAPI 3.1 contract.

#### Scenario: Request violates the contract

- **WHEN** a request body, parameter, or query is invalid
- **THEN** the service responds with RFC 9457 Problem Details and status `400`

### Requirement: Safe observability

The service SHALL emit structured request logs without request bodies and redact credentials.

#### Scenario: Credentials are logged accidentally

- **WHEN** a structured log includes a password, token, authorization header, or cookie
- **THEN** the value is replaced with `[REDACTED]`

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
