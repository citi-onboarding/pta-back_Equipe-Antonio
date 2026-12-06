## 1. SDD

- [x] 1.1 Record S2-21 in the proposal, design, and capability deltas. Use the merged S2-22 weekly-revenue delta as the revenue baseline.

## 2. Slice A — Seller at issue and weekly revenue

- [x] 2.1 Red. Write and run the narrow integration tests for the Recife boundary, deterministic transfers, stable totals, no transfers and updates in the same session (T04, T05, T09–T11). Exercise the S2-22 spreadsheet boundary.
- [x] 2.2 Green. Implement the shared seller-at-issue rule and apply it to ERP revenue. Re-run the tests.
- [x] 2.3 Refactor. Check the shared expression and revenue query for clarity. Re-run the tests.

## 3. Slice B — Search, record and API contract

- [x] 3.1 Red. Write and run narrow tests for search and title access, denied access, multiple periods, reverse transfers, full access, safe failures, no transfers, next-request visibility and response schemas (T01–T03, T05–T08, T10, T11, T15).
- [x] 3.2 Green. Implement scoped reads, nullable former-seller credit and the documented response schemas. Re-run the tests.
- [x] 3.3 Refactor. Review scoped query composition and response construction. Re-run the tests.

## 4. Slice C — Authorization guards and speed

- [x] 4.1 Red. Write and run overdue-list and order-creation guards (T12, T13), expected to pass immediately, and the seeded response-time scenarios (T14).
- [x] 4.2 Green. Address any acceptance failure within S2-21 scope and re-run the narrow tests.
- [x] 4.3 Refactor. Review the seeded fixtures and test clarity. Re-run the tests.

## 5. Consolidation

- [x] 5.1 Capture `EXPLAIN (ANALYZE)` on T14 data and decide whether an additive index is justified.
- [x] 5.2 Write and index the new ADR. Generate the OpenAPI document.
- [x] 5.3 Run format, verification (including typecheck and strict OpenSpec validation), coverage, integration, and build. Run the container gate if an index migration was added.
- [x] 5.4 Verify scope and write the change summary. Keep the OpenSpec change active as authorized.
- [x] 5.5 Record one Gate 2 review against `origin/develop` with `citi-review-change`. The same reviewer passed the two corrections on recheck.
- [x] 5.6 Prepare the PR description and retain the verification evidence. Commit, push and open the PR only as authorized.

## 6. Review corrections (back #47)

- [x] 6.1 Merge `origin/develop` (S2-28, `6400300`). Keep both change index lines and take the shared `revenueReceivables` section of `develop`.
- [x] 6.2 Red. Write and run the month tests (transfer in the middle of November, same seller in the week and the month, spreadsheet titles before the first transfer, customer without a transfer), the HTTP month detail with a transfer and the documentation test. Truncate `customer_seller_changes` in the month tests.
- [x] 6.3 Green. Compute the seller at issue for every title in `revenueReceivables`. Run `EXPLAIN (ANALYZE, VERBOSE)` of the week, the series and the month detail on the T14 fixture.
- [x] 6.4 Publish the customer record as a union discriminated by `access`, with the same JSON. Regenerate the OpenAPI document.
- [x] 6.5 Update the OpenAPI descriptions, the capability delta (week and month detail), ADR-0023 (accepted) and the change summaries.
- [ ] 6.6 Run format, verification, coverage, integration and build, then push and wait for CI.
