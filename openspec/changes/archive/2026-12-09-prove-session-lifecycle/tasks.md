## 1. SDD

- [x] 1.1 Bound S3-34 PR 1 from the task card, the approved prompt (Gate 1 PASS, 2026-12-09) and the `user-authentication` specification.
- [x] 1.2 Write the proposal and design, declare `skip_specs: true` and run `openspec validate prove-session-lifecycle --strict`.

## 2. Red

The developer writes the tests. T01 to T05 pass against the current code, then fail under the mutation, and pass again once it is reverted.

- [x] 2.1 T01: 20 failed sign-ins from one address block the right password with 429 and `Retry-After: 900`; accepted again at 15 minutes. Mutation: `addressAttemptLimit = 21`.
- [x] 2.2 T02: 429 until the end of the email window (`Retry-After: 1` one second before), 200 at 15 minutes. Mutation: `attemptWindowMs = 16 * 60_000`.
- [x] 2.3 T03: hourly calls keep the session for 11 hours; 2 idle hours end it. Mutation: renewal without writing the deadline.
- [x] 2.4 T04: a failed session insert answers 500, creates no session and keeps both counters. Mutation: clear the email count in its own earlier transaction.
- [x] 2.5 T05: the request log of sign-in, failure, current user and sign-out holds no token, password or email. Mutation: log the issued token.

T06 to T11 are written as `it.fails`: they pass, then fail on the expected assertion as `it`, and turn red under their mutation.

- [x] 2.6 T06 and T07 (A1): a session in use is rejected, and cannot sign out, 12 hours after sign-in. Mutation: renewal without writing the deadline.
- [x] 2.7 T08, T09 and T10 (A2): sign-in, current user and a private business route answer `Cache-Control: no-store`. Mutation: set the header on every response.
- [x] 2.8 T11 (A3): the command revokes every session of one user, keeps the others and prints no token or email. Mutation: a temporary stub script.

## 3. Green

- [x] 3.1 Not applicable: no production code changes in this pull request.

## 4. Refactor

- [x] 4.1 Review the new test file and helper for clarity and keep every test green.

## 5. Consolidation

- [x] 5.1 Run the new file 3 times in a row.
- [x] 5.2 Run `pnpm format:check`, `pnpm verify` (includes typecheck), `pnpm test:coverage`, `pnpm build` and `pnpm test:integration`, and record each result.
- [x] 5.3 Write `docs/changes/prove-session-lifecycle.md` from `docs/templates/change.md`.
- [ ] 5.4 Pass Gate 2 and prepare the pull request with the research plan and the findings table. Open at archive time: Gate 2 runs on the archived change, and a later commit would cancel its verdict.
