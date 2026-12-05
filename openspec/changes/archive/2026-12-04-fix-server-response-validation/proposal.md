## Why

Malformed server-generated login and ERP synchronization responses currently surface as client validation errors (400) without an error log. This misattributes server faults and can expose schema details.

## What Changes

- Return a generic 500 Problem Details response and record a safe error log when any of the five affected response bodies fails its Zod schema.
- Preserve existing success payloads, status codes, request validation, authorization, and ERP synchronization behavior.
- Type the shared response-validation helper against its schema so response shape mistakes fail TypeScript checking.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `user-authentication`: Treat malformed login and current-user responses as server faults.
- `erp-sync`: Treat malformed run, status, and run-history responses as server faults.

## Impact

- API: Only invalid server-generated responses change from 400 to generic 500; valid contracts and generated OpenAPI remain unchanged.
- Database: No migration or persistence change.
- Security: No token, email, credential, request body, or response body may enter the error log or client error.
- Observability: The existing request error handler logs a fixed error, with route and request ID available from request context.
- Documentation: OpenSpec deltas, change summary, and PR plan; no new dependency or ADR expected.
