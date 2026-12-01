## Context

See proposal.md. `express.json()` is mounted before every route in `create-app.ts`. When it fails, it raises an error that carries `status` (400, 413 or 415), a `type` (`entity.parse.failed`, `entity.too.large`, `charset.unsupported`, `encoding.unsupported`) and, for a parse failure, the raw text in `body`. The `problemHandler` in `src/shared/http/problem.ts` only knows the Zod error and `HttpProblem`; everything else is a 500 that logs `{ err: error }`, and the standard error serializer of the logger writes the own enumerable properties of the error, so `body` is logged.

## Goals / Non-Goals

**Goals:** answer a client error as a client error, and never log what the client sent in that body.

**Non-Goals:** redacting free text inside logs in general; changing the size limit; any change in the modules.

## Decisions

**D1 Handle it in the shared handler, before the generic 500.** The branch is recognized by the error `type` string that the body reader sets and by a status among 400, 413 and 415, so an unrelated error that happens to have a `status` is still a 500. _Rejected:_ a new middleware right after `express.json()` (it would split the error mapping across two places and a later route-level parser would not be covered); wrapping the parser in each module (duplication, and a module can forget it).

**D2 Fixed details, no echo.** The detail is a fixed sentence per status ("The request body is not valid JSON.", "The request body is too large.", "The request body uses an unsupported charset or encoding."). The position or the message of the parser is not returned, because they can quote the body.

**D3 Not logged at all.** The handler does not call the logger for these errors and never passes the error object. The request log of the HTTP layer already records the status without body or query string, which is enough to count them. _Rejected:_ logging only the `type` (a new log line with little value; it can be added later without a contract change).

**D4 One Problem `type` for each case is not needed.** The standard `about:blank` type with the status is enough, as for the other errors of the handler; the clients do not branch on them.

## Risks / Trade-offs

- A future parser error with another `type` would still be a 500 with the body in the log → the test covers the four known types, and the handler keeps logging unknown errors (it cannot know they are safe); a follow-up can redact `err.body` in the logger for every error.
- Not logging means no trace of the mistake → the request log has the status and the path.
