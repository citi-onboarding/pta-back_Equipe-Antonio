## 1. SDD

- [x] 1.1 Review this test-only change against the S3-38 card and existing order capability specs.
- [x] 1.2 Record independent Portão 1 verdict and resolve proven blockers.

## 2. Red

- [x] 2.1 Write the migrated-Postgres, real-login lifecycle test for credit block, finance queue, double clicks, and seller history.
- [x] 2.2 Add the blocked-to-draft revision, stale SENDING reconciliation, and ERP 429 tests; run each through the composed application.
- [x] 2.3 Add expected-failure tests for A1, A2, A3 and A4, each named with its finding ID and asserting the desired observable behavior; observe each fail as a plain test before marking it.

## 3. Green

- [x] 3.1 Complete the test-only fixture and make ordinary lifecycle tests pass; leave real findings as `it.fails`.
- [x] 3.2 Run the narrow integration file and confirm the findings fail for the intended assertions.

## 4. Refactor

- [x] 4.1 Keep the fixture helpers minimal, format the file, and rerun the narrow integration file.

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify`, applicable integration tests, coverage and build; record actual output and environment limits.
- [x] 5.2 Run `openspec validate s3-38-order-lifecycle-tests --strict` and complete the change document.
- [x] 5.3 Obtain independent Portão 2 review of the diff and evidence, then prepare the local PR body and finding table.
