---
change_id: handle-unreadable-request-body
date: 2026-12-01
status: in-progress
owners: [Bruno Rodrigues]
tags: [security, logging, errors, login]
related_adrs: [ADR-0014]
openspec_change: openspec/changes/archive/2026-12-01-handle-unreadable-request-body/
---

# A request body that cannot be read (S2-02 review follow-up)

## Objective

A body that is not valid JSON was answered 500 and the shared error handler logged the whole error, including the raw text of the body (`err.body`). On the login route that text holds the password, and the logger only redacts a top-level `password` key, not a string that contains it. The goal is to answer such a request as the client error it is and never to write any part of the body to the log. The defect was found in the review of PR #21 and existed before it.

## Change made

- `src/shared/http/problem.ts`: the `problemHandler` recognizes the errors of the JSON body reader of Express by their `type` and the matching status, and answers them with RFC 9457 Problem Details and a fixed detail: `entity.parse.failed` is 400 ("The request body is not valid JSON."), `entity.too.large` is 413 ("The request body is too large."), `charset.unsupported` and `encoding.unsupported` are 415 ("The request body uses an unsupported charset or content encoding.").
- These errors are not logged, so the error object and its `body` never reach the log. The request log of the HTTP layer still records the path and the status, without body or query string.
- Any other error keeps its behavior: 500 with a generic detail, logged. A body reader type with a status that does not match (for example `entity.parse.failed` with 500) and an unrelated error that carries a client `status` also stay 500.
- The main spec `backend-foundation` is updated through a MODIFIED delta of "Executable HTTP contract" and "Safe observability".
- Follow-up of 2026-12-06 (review of the release from `develop` to `main`, findings B1, B2 and B10), without a new OpenSpec change, as the other review corrections; the main spec `backend-foundation` was edited directly:
  - `src/app/create-app.ts`: `express.json` runs with `inflate: false`. A body with any content encoding other than `identity` raises `encoding.unsupported`, already mapped to 415, before zlib reads a byte. No client of the API compresses a request body.
  - `src/app/create-app.ts`: the global limiter (100 requests a minute per client, outside the test environment) moved before `express.json`, so a body that cannot be read also counts against the limit.
  - `pnpm-workspace.yaml`: `body-parser` is pinned to 2.4.0 (GHSA-27r3-jxmh-p828, a compressed body followed by extra bytes), which also brings `qs` 6.17.1.

## Resulting behavior

- A login body cut in the middle answers 400 with Problem Details and the fixed detail; the answer and the log contain neither the password nor the e-mail.
- A body above 1 MB answers 413; an unsupported charset or content encoding answers 415.
- An unknown error still answers 500 with a generic detail and is logged.
- A compressed body (`gzip`, `deflate`, `br`, valid, corrupted or followed by extra bytes) answers 415 with the same fixed detail, is never decompressed and is not logged. Before 2026-12-06, a valid compressed body was inflated, and a corrupted gzip body answered 500 with an `Unhandled request error` log.
- Outside the test environment, a client that has spent its 100 requests of the minute gets 429 even for a body that cannot be read, and 100 unreadable bodies spend the limit.

## Impact

- **API**: the status of an unreadable body changes from 500 to 400, 413 or 415 with Problem Details; `POST /api/v1/orders`, `PUT /api/v1/orders/{id}/items` and `POST /api/v1/auth/login` document the 413 and the 415, and their 400 accepts a problem without `errors` (a body that is not valid JSON) as well as the validation problem. **Security**: closes the leak of credentials and personal data that arrive in a malformed body, login first. **Operations**: fewer 500s caused by client mistakes; no new log line.
- **Risk: high** (login logs). The change is carried by the PR of S2-02 (#21), so Antonio reviews it there.
- Not covered: redacting free text in logs in general and the size limit. The order of the global limiter was settled on 2026-12-06 (above). A future parser error with another `type` would still be a 500 with the body in the log; a follow-up can redact `err.body` in the logger for every error.

## Validations executed

Node.js v24.12.0, on 2026-12-02, on the S2-02 branch after merging `develop` (`cf0e924`, with the S2-01 production database work), the review fixes of item 21.5 and the 400 of a body that is not valid JSON in the contract.

| Command                 | Result                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm format:check`     | `All matched files use Prettier code style!`                                                                                                                       |
| `pnpm verify`           | exit 0: `Test Files 37 passed (37)`, `Tests 604 passed (604)`, architecture `3 passed (3)`, `spec:validate` `10 passed, 0 failed`, `openapi:check`, `skills:check` |
| `pnpm test:coverage`    | exit 0: statements 96.9%, branches 94.31%, functions 96.69%, lines 97.81% (thresholds 90/90/90/85)                                                                 |
| `pnpm build`            | exit 0                                                                                                                                                             |
| `pnpm test:integration` | exit 0: `Test Files 16 passed (16)`, `Tests 325 passed (325)`                                                                                                      |
| `pnpm openapi:check`    | passes; `openapi.json` regenerated with the 413 and 415 of the three JSON-body routes and their 400 as `anyOf`                                                     |
| `pnpm test:container`   | exit 0: `Production container smoke test passed.` (the branch has the orders migration, so the container check applies)                                            |

Red evidence: `vitest run src/shared/http/problem src/app/create-app.test.ts` before the code: 6 failed, 45 passed (`expected 500 to be 400`, `expected 500 to be 413`, `expected "vi.fn()" to be called with arguments: [ 400 ]`). Green: 51 passed. A defect of the first version (an error without `type` crashed the guard) was caught by the existing test "logs and hides unexpected errors" and by `tsc`. Mutation checks: with the new branch disabled, the two app tests fail; with the 400 kept but the error still logged, six tests fail, among them `expected '{"level":50,…' not to contain 'segredo123'`, which shows that the log of the previous behavior contained the password.

Follow-up of 2026-12-06 (B1, B2, B10), Node.js v22, on the branch `fix/release-security` at `7b8d75c`: `pnpm format:check` passes; `pnpm verify` exit 0 (`Test Files 69 passed (69)`, `Tests 1601 passed (1601)`, `spec:validate` `20 passed, 0 failed`, `openapi:check`); `pnpm test:coverage` exit 0 (lines 94.5%, branches 90.45%); `pnpm build` exit 0; `pnpm test:integration` exit 0 (`Test Files 33 passed (33)`, `Tests 816 passed (816)`); `pnpm test:container` exit 0 (`Production container smoke test passed.`); `pnpm audit --prod` from 18 advisories to 5, all in the Prisma CLI chain. Red evidence: `vitest run src/app/create-app.test.ts -t "compressed body|request limit"` before the code, 9 failed (`expected 500 to be 415`, `expected 400 to be 429`, `expected 429 "Too Many Requests", got 200 "OK"`); with `inflate: false` only, 3 failed (`expected 415 to be 429`); with the limiter moved, 68 of 68 passed. A probe against the production image (`body-parser` 2.4.0, `qs` 6.17.1): a gzip bomb and compressed bodies followed by extra bytes answered 415 with the API alive, and once the limit was spent an invalid JSON body and a gzip body answered 429; no error log, no restart.

## Related artifacts

- Proposal, design, tasks and delta spec: `openspec/changes/archive/2026-12-01-handle-unreadable-request-body/`
- ADR: [ADR-0014](../adr/0014-unreadable-request-bodies-are-client-errors-and-never-logged.md). The decision changes the shared handler of every route and establishes the invariant that an unreadable body is never logged, so it is cross-cutting and was recorded after the gate 1 review of the task asked for it.
- Related: ADR-0007 (nothing from the customer in logs)

## Usage

An unreadable body answers `{ "status": 400, "title": "Bad Request", "detail": "The request body is not valid JSON.", ... }`; the other two answers use 413 and 415.

## Implementation notes

Not applicable.
