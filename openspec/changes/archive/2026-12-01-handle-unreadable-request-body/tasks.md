## 1. SDD

- [x] 1.1 Review the proposal, the design and the modified `backend-foundation` requirements; run `openspec validate handle-unreadable-request-body --strict`

## 2. Red

- [x] 2.1 Unit tests of the shared handler: a parse failure is 400, a too large body is 413, an unsupported charset or encoding is 415, with a fixed detail, no echo of the body, and nothing logged
- [x] 2.2 Test that an unknown error with a `status` is still a 500 and is logged
- [x] 2.3 Integration test with the real app: a login body cut in the middle answers 400 and the captured log contains no part of the body

## 3. Green

- [x] 3.1 Recognize the body reader errors in `problemHandler` and answer them without logging, before the generic 500

## 4. Refactor

- [x] 4.1 Keep the mapping readable (one table of status, detail), with every test green

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm build`, `pnpm test:integration` and `pnpm openapi:check`
- [x] 5.2 Write `docs/changes/handle-unreadable-request-body.md`; evaluate the ADR (expected: Not applicable)
- [ ] 5.3 After explicit user confirmation, archive the change; commit with `[task:S2-02]`
- [ ] 5.4 Run gate 2 again (`/citi-gate2 S2-02`) and update the PR
