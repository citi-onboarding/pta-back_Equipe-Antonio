## Why

When a client sends a body that cannot be read as JSON, the service answers 500 instead of 400, and the shared error handler writes the whole error to the log, including the raw text of the body (`err.body`). On the login route that text holds the password. The log redaction only hides a top-level `password` key, so a string that contains the password passes. This was found in the review of PR #21 (S2-02); it existed before that PR and it affects every route that reads JSON, the login included.

## What Changes

- A body that is not valid JSON is answered 400 with RFC 9457 Problem Details and a fixed detail that does not repeat any part of the body.
- A body above the size limit is answered 413, and an unsupported charset or content encoding 415, with Problem Details and a fixed detail, instead of 500.
- None of these errors writes the error object, the raw body or any part of it to the log; the request log of the HTTP layer stays as it is (no body, no query string).
- Every other unexpected error keeps its behavior: 500 with a generic detail, logged.
- Non-goals: no change to the redaction paths of the logger, to validation with Zod, to rate limiting or to the size limit (1 MB); no new route and no change of the OpenAPI paths.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `backend-foundation`: the requirements "Executable HTTP contract" (a body that cannot be read is a client error) and "Safe observability" (an unreadable body is never logged).

## Impact

- **API**: the status of a malformed, oversized or unsupported body changes from 500 to 400, 413 and 415 with Problem Details; additive for clients, and no OpenAPI path changes. The shared Problem schema already allows these statuses.
- **Security**: closes the leak of credentials, tokens and personal data that arrive in a malformed body (login first); the risk of the change is **high** because it touches the login route's logs, so Antonio reviews.
- **Observability**: fewer 500s from client mistakes; no new log line for these errors.
- **Database**: none. **Documentation**: a change summary; no ADR expected (a local fix of an error branch).
