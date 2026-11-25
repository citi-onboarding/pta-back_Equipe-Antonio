## 1. SDD

- [x] 1.1 Record the Swagger listing contract, ERP identity fields, date coverage and rate-limit response.
- [x] 1.2 Define acceptance scenarios and record the deferred historical credit decision in the proposal.

## 2. Red

- [x] 2.1 Write the configuration scenario against the existing environment parser using synthetic credentials.
- [ ] 2.2 Cover pagination, incremental filters, authentication to the ERP and retry handling with sanitized HTTP fixtures.
- [ ] 2.3 Write PostgreSQL integration tests for all three resources, duplicate replay, changes, integer cents and rollback of a failed page.
- [ ] 2.4 Exercise the deadline, rate-limit cooldown, checkpoint resume, overlapping triggers and last successful round using a controlled clock.
- [ ] 2.5 Cover the local command and both HTTP operations, including signed-in status, administrator, scheduler and denial cases.

## 3. Green

- [x] 3.1 Read server settings and add blank variable entries to .env.example.
- [ ] 3.2 Implement the validated shared ERP client and bounded retries against the Red fixtures.
- [ ] 3.3 Add migrations for customers, products, receivables and sync_state. Commit validated pages atomically with their checkpoints.
- [ ] 3.4 Implement incremental rounds and deadline-aware recovery. Verify retries and concurrency preserve committed data.
- [ ] 3.5 Wire the scheduler and local command to the service, integrate S1-01 guards when available, and regenerate openapi.json.

## 4. Refactor

- [ ] 4.1 For each matching Red and Green pair above, review the boundaries and simplify with the same tests green before starting the next slice. Capture each phase result.

## 5. Consolidation

- [ ] 5.1 Check formatting, typecheck, lint, coverage, strict OpenSpec validation, generated OpenAPI and build. Run integration and migration/container gates against PostgreSQL without live ERP calls.
- [ ] 5.2 Document operator setup, scheduling and recovery. Carry the deferred credit decision into the change summary and assess ADR criteria.
- [ ] 5.3 Prepare the pull request against develop for Bruno's review with TDD evidence. Obtain separate approval before archiving.
