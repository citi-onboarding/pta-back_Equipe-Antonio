---
title: ADR-0014
status: proposed
date: 2026-12-01
owners: [Bruno Rodrigues]
tags: [security, logging, errors, login, backend-foundation]
supersedes: null
superseded_by: null
---

# 0014: Unreadable request bodies are client errors and are never logged

## Context

`express.json()` runs before every route. When a client sends a body that cannot be read, it raises an error that carries a `status`, a `type` and, for a parse failure, the raw text of the body in `body`. The shared `problemHandler` only knew the Zod error and `HttpProblem`, so this error became a 500 and the handler logged it with `request.log.error({ err: error })`. The standard error serializer of the logger writes the own enumerable properties of the error, so the raw body reached the log. On the login route that text holds the password, and the logger redacts only a top-level `password` key, not a string that contains it.

This was found in the review of the order draft pull request (S2-02). It existed before that task, and it affects every route that reads JSON, so it is a cross-cutting rule of the shared handler and of what the service may write to its logs.

## Decision

1. The shared `problemHandler` recognizes the errors of the JSON body reader by the pair `type` and `status`, and answers them with RFC 9457 Problem Details and a fixed detail that repeats no part of the body: `entity.parse.failed` with 400 ("The request body is not valid JSON."), `entity.too.large` with 413 ("The request body is too large."), and `charset.unsupported` and `encoding.unsupported` with 415 ("The request body uses an unsupported charset or content encoding.").
2. These errors are **never logged**: neither the error object, nor its `body`, nor its message. The request log of the HTTP layer already records the status and the path, without body or query string, which is enough to count them.
3. Any other error keeps its behavior: a 500 with a generic detail, logged. A body reader `type` with a status that does not match its pair, and an unrelated error that happens to carry a client `status`, are also 500 and logged, because the handler cannot know that they are safe.
4. The body size limit (1 MB), the redaction paths of the logger and the validation with Zod do not change.

Future changes must keep the invariant: nothing the client sent in a body that could not be read is written to the logs.

## Consequences

### Positive

- A client mistake is answered as a client error (400, 413 or 415) and stops raising server-error alarms.
- The password of a login whose JSON is cut in the middle no longer reaches the log, and the rule is tested at the handler and on the real application with the real logger.
- One place maps the errors of the body reader, so no module has to remember it.

### Negative

- The mapping is a list of known `type` values. The errors of the body reader that are not in it today, for example `request.aborted` (400) and `request.size.invalid` (400), and any parser error with a new `type`, stay a 500 that is logged, and a parse-like error among them could still put a body in the log. They are known follow-ups.
- There is no trace of why a body was refused, only the status and the path.
- The detail is fixed, so a developer does not see the position of the syntax error in the answer; the parser message can quote the body, so it is not returned.

## Alternatives considered

### A middleware right after `express.json()`

It would handle the error before it reaches the shared handler. It was not chosen because it splits the error mapping across two places, and a parser mounted later on a single route would not be covered.

### Handling it in each module

Every module that reads a body would map the error. It was not chosen because of the duplication, and because a new module can forget it and leak again.

### Logging only the `type` of the error

It would leave a trace of each refused body. It was not chosen because it adds a log line with little value; it can be added later without changing the contract.

### Redacting `err.body` in the logger for every error

It would also cover the errors that are not mapped. It was not chosen as the only measure because it hides the symptom for one property name, and the handler would still answer the client error as a 500. It stays a follow-up that complements this decision.

## References

- Change summary: `docs/changes/handle-unreadable-request-body.md`
- OpenSpec change: `openspec/changes/archive/2026-12-01-handle-unreadable-request-body/` (capability `backend-foundation`, requirements "Executable HTTP contract" and "Safe observability")
- ADR-0007 (nothing from the customer in the logs), ADR-0012 (order draft), pull request #21 (S2-02)
