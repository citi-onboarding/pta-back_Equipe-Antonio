## ADDED Requirements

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
