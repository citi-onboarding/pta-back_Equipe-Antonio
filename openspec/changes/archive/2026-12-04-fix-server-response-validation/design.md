## Context

See proposal.md. The existing `sendValidated` helper maps server response mismatches to the generic error handler. Authentication and ERP synchronization still call Zod `parse` directly before serialization, so the handler interprets those mismatches as invalid client input.

## Goals / Non-Goals

**Goals:** Use the existing response boundary in five places and make its body argument schema-aware at compile time.

**Non-Goals:** Change request validation, session parsing, authorization, success contracts, synchronization orchestration, or error-handler behavior. One session edge changes as a side effect: a `/me` request that reaches the route without a session user, which only happens if the server mounts the route without `authenticate`, now answers 500 instead of 400.

## Decisions

- Call `sendValidated` for each of the five serialized responses. Keep the existing query `parse` for `/runs`, because a bad query is a client error. Reuse the existing fixed error and centralized request logger; adding route-specific logging could leak sensitive values or duplicate logs.
- Parameterize the helper with `S extends ZodType` and type its body as `z.output<S>`. This catches structural mistakes in server-built responses while retaining runtime validation for invalid values and untrusted data. Keeping `unknown` would miss compile-time errors; a route-specific helper would duplicate behavior.
- In `/me`, a missing `authenticatedUser` throws a fixed server error before the response is built. The `authenticate` middleware always runs first, so a missing user is a mounting defect, as in the customers router's `sessionOf`, and not a client error.
- Keep the existing schemas and generated OpenAPI contract. The valid payload and status codes are unchanged; the previous 400 from malformed server output was an implementation defect.

## Risks / Trade-offs

- Login is a high-risk route. Test the exact generic 500, and read the log line written by the real logger, after pino serializes the error and its causes, for token, email, password, and schema field names.
- `z.output<S>` may reveal existing type mismatches in other callers. Resolve only those needed for this shared signature, while preserving runtime behavior.
- The existing agent-run reader exposes `purpose` and step `kind` as broad strings, and stored triage detail is typed `unknown`. Their existing calls need narrow type assertions at the response boundary: in agent runs only those two fields are asserted, so the rest of each body is still checked at compile time; the triage detail is asserted whole because it is read back as `unknown`. Runtime schema validation remains authoritative. No behavior in those modules changes.

## Migration Plan

No migration. Deploy as a compatible server-side fix; rollback is the prior commit. The error classification changes only when the server generates an invalid response.
