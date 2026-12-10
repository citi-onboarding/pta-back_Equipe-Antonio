## 1. SDD

- [x] 1.1 Write the proposal, spec delta and design, and run `openspec validate forbid-api-response-caching --strict`.

## 2. Red

- [x] 2.1 The developer removes `.fails` from the three `S3-34-A2` tests and writes the tests for `429`, `400`, `401`, `500` and the liveness route. Run them and record the failures.

## 3. Green

- [x] 3.1 Add the middleware and mount it on `/api/v1`.

## 4. Refactor

- [x] 4.1 Review, and prove the liveness test by mounting the middleware on the whole application.

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify` (includes typecheck), `pnpm test:coverage`, `pnpm build` and `pnpm test:integration`.
- [x] 5.2 Write the change summary and the ADR.
