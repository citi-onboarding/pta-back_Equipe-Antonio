## 1. SDD

- [x] 1.1 Record the Swagger listing contract, ERP identity fields, date coverage and rate-limit response.
- [x] 1.2 Define acceptance scenarios and record the deferred historical credit decision in the proposal.

## 2. Red

- [x] 2.1 Write the configuration scenario against the existing environment parser using synthetic credentials.
- [x] 2.2 Cover pagination, incremental filters, authentication to the ERP and retry handling with sanitized HTTP fixtures.
- [x] 2.3 Write PostgreSQL integration tests for all three resources, duplicate replay, changes, integer cents and rollback of a failed page.
- [x] 2.4 Exercise the deadline, rate-limit cooldown, checkpoint resume, overlapping triggers and last successful round using a controlled clock.
- [x] 2.5 Cover the local command and both HTTP operations, including signed-in status, administrator, scheduler and denial cases.

## 3. Green

- [x] 3.1 Read server settings and add blank variable entries to .env.example.
- [x] 3.2 Implement the validated shared ERP client and bounded retries against the Red fixtures.
- [x] 3.3 Add migrations for customers, products, receivables and sync_state. Commit validated pages atomically with their checkpoints.
- [x] 3.4 Implement incremental rounds and deadline-aware recovery. Verify retries and concurrency preserve committed data.
- [x] 3.5 Wire the scheduler and local command to the service, integrate S1-01 guards when available, and regenerate openapi.json. (The S1-01 guards were composed after the merge with `develop`; see `tdd-evidence.md`.)

## 4. Refactor

- [x] 4.1 For each matching Red and Green pair above, review the boundaries and simplify with the same tests green before starting the next slice. Capture each phase result.

## 5. Consolidation

- [x] 5.1 Check formatting, typecheck, lint, coverage, strict OpenSpec validation, generated OpenAPI and build. Run integration and migration/container gates against PostgreSQL without live ERP calls.
- [x] 5.2 Document operator setup, scheduling and recovery. Carry the deferred credit decision into the change summary and assess ADR criteria.
- [ ] 5.3 Prepare the pull request against develop for Bruno's review with TDD evidence. Obtain separate approval before archiving.

## 6. Review findings: SDD

- [x] 6.1 Specify observable pagination drift, pending-resource priority, database deadlines, transient retry, cooldown races and HTTP-date Retry-After.
- [ ] 6.2 Confirm the ERP's ordering, snapshot or cursor guarantee and record the attainable completeness claim before closing the pagination finding.
  - Swagger 3.3.0 was rechecked on 2026-11-25 and documents none of these guarantees. The residual risk is recorded in the contract, operations guide and change summary; ERP-owner confirmation is still required.

## 7. Review findings: Red

- [x] 7.1 Write failing tests for page drift, legacy checkpoints and resume order against changed ERP listings.
- [x] 7.2 Write failing tests for deadline-bound PostgreSQL work and unrepresentable Retry-After delays; retain the completed transient-retry and cooldown-race evidence.
- [x] 7.3 Write failing tests for HTTP-date Retry-After and malformed or past values.

## 8. Review findings: Green

- [x] 8.1 Implement detectable page-drift recovery, safe legacy-checkpoint replay and pending-resource priority while preserving the completed filter.
- [x] 8.2 Bound database work and reject unrepresentable Retry-After delays; retain the completed service-owned retry and cooldown recheck.
- [x] 8.3 Parse both supported Retry-After forms using the injected clock.

## 9. Review findings: Refactor and consolidation

- [x] 9.1 Review the changed boundaries after each Red and Green group and retain the test evidence.
- [x] 9.2 Run format, typecheck, lint, unit, coverage, strict OpenSpec, OpenAPI, integration, build and container gates; update the change summary and any affected ADR before handoff.

## 10. Develop merge, S1-01 guards and seller history

- [x] 10.1 SDD: specify the customer seller history requirement and record the `customer_seller_changes` decision in the design.
- [x] 10.2 SDD: specify the resumed-scan drift scenario; update the design context, migration order, S1-01 composition and open questions.
- [x] 10.3 Merge `develop`, regenerate the Prisma client and OpenAPI from the merged sources, and renumber the ERP ADR to 0003.
- [x] 10.4 Order this change's migrations after develop's by renaming them to `20261126000000` … `20261126000800` with byte-identical SQL.
- [x] 10.5 Red, Green and Refactor: compose S1-01 authentication and the ADMIN role as the sync route guards, return the guard result from the run router, and declare the route security in OpenAPI.
- [x] 10.6 Red, Green and Refactor: record seller changes in the customer page transaction with the `customer_seller_changes` table.
- [x] 10.7 Red: the developer writes a test for a resumed scan whose saved total changed, and proves it with a temporary mutation because the behavior already exists.
- [x] 10.8 Red: the developer writes PostgreSQL integration tests for the S1-01 guards on the sync routes (seller reads status, administrator starts a round, seller and anonymous caller refused), and proves them with temporary mutations because the behavior already exists.
- [x] 10.9 Consolidation: run format, verify, coverage, build, integration and container gates; update the change summary, operations guide and ADR decision.

## 11. Self-review findings

- [x] 11.1 SDD: specify a second seller change with the same ERP modification time and align the design with insert-or-skip.
- [x] 11.2 Red: the developer writes a PostgreSQL test in which a second seller change with the same ERP modification time currently fails the customer page.
- [x] 11.3 Green and Refactor: record seller changes insert-or-skip so the page is saved.
- [x] 11.4 Red: the developer writes unit tests for the local command's exit codes and messages for every round result, proved with temporary mutations because the behavior already exists.
- [x] 11.5 Consolidation: document the global one-second connection timeout in ADR-0003 and the change summary, rerun the gates and update the evidence.

## 12. Second review (Bruno, 2026-11-26)

- [x] 12.1 SDD: specify full customer scans on every round, a seller change without a new modification time, and both changes of A → B → A with the same modification time; update the design and the proposal.
- [x] 12.2 Red: the developer writes failing tests for customer scans without `atualizadoDesde` and for a seller change whose modification time did not change.
- [x] 12.3 Green and Refactor: read customers in full on every round while products and receivables stay incremental.
- [x] 12.4 Red: the developer writes a failing PostgreSQL test in which A → B → A with the same modification time records both changes, and a structural test for the dropped unique key.
- [x] 12.5 Green and Refactor: add the corrective migration that drops the unique key and adds a non-unique index, regenerate the client and record changes with a plain insert.
- [x] 12.6 Consolidation: update ADR-0004, the change summary, the operations guide and the evidence; rerun every gate.

## 13. Third review (Antonio, 2026-11-26)

- [x] 13.1 SDD: specify the configuration checks, the database connection wait, gateway retries, round logging and the lease release; clarify the seller change time.
- [x] 13.2 Red, Green and Refactor: bound database connection waits by `DATABASE_CONNECTION_TIMEOUT_MS` (default 5 s).
- [x] 13.3 Red, Green and Refactor: require https for `ERP_API_URL` outside localhost and 32 characters for `SYNC_CRON_SECRET`.
- [x] 13.4 Red, Green and Refactor: retry HTTP 502 and 504 as ERP unavailability.
- [x] 13.5 Red, Green and Refactor: log every round result with safe error details.
- [x] 13.6 Red, Green and Refactor: keep the round result when the lease cannot be released.
- [x] 13.8 Red, Green and Refactor: report a trigger that outwaits the lease row lock as already running.
- [x] 13.9 Red, Green and Refactor: cap an advertised cooldown at 24 hours.
- [x] 13.10 Red, Green and Refactor: reject an ERP address with a path.
- [x] 13.7 Documentation: ADR-0003, ADR-0004, operations guide, ERP contract, change summary and evidence; rerun every gate.

## 14. Follow-up after the merge (2026-11-26)

- [x] 14.1 Red, Green and Refactor: report a request cut by the deadline after saved pages as interrupted.
- [x] 14.2 Red, Green and Refactor: reject ERP integers outside the PostgreSQL integer range.
- [x] 14.3 Assert the exact round result in the incomplete scan tests.

## 15. Review fixes for the follow-up (2026-11-27)

- [ ] 15.1 SDD: judge a request cut by the deadline per resource, in the specification and design.
- [ ] 15.2 Drive the cut request test with fake timers, keeping the real ERP client.
- [ ] 15.3 Red: write the tests for a listing that stalls on its first request, with nothing saved and with only other resources saved.
- [ ] 15.4 Green: track the saved page per resource and remove the round-wide progress state.
- [ ] 15.5 Write the tests for the `INTEGER` limits of the nine ERP integers, and for a rejected value being neither saved, quoted nor logged.
- [ ] 15.6 Consolidation: run the tests, typecheck, strict OpenSpec validation and every gate; update the evidence, change summary and pull request.
