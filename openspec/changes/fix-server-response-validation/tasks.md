## 1. SDD

- [x] 1.1 Validate the proposal, authentication and ERP synchronization delta specs, design, and scenario-to-test map before code.

## 2. Red

- [x] 2.1 Write and run failing route tests for malformed login and current-user responses, generic 500, safe log, and invalid login input 400.
- [x] 2.2 Write and run failing route tests for malformed synchronization run, status, and history responses, safe logs, and invalid paging 400.
- [x] 2.3 Add a compile-time test that rejects a body incompatible with its response schema.

## 3. Green

- [x] 3.1 Type `sendValidated` with a schema generic and use it for the five response sites without changing input validation.
- [x] 3.2 Run the narrow route tests and typecheck until all new assertions pass.

## 4. Refactor

- [x] 4.1 Simplify test setup and production edits without changing behavior; rerun the focused tests.

## 5. Consolidation

- [x] 5.1 Run format, verify, coverage, integration, build, and strict OpenSpec validation; record observed results and environment limits.
- [x] 5.2 Review the diff independently, write the change summary and PR plan, and keep the change unarchived pending authorization.

## 6. Review corrections (Antonio's session, 05/12)

- [x] 6.1 Merge `develop` with S2-15 and S2-04 and prove the new `sendValidated` callers with `typecheck`.
- [x] 6.2 Read the route fault logs through the real logger and fail on a leaked cause or schema field name.
- [x] 6.3 Narrow only `purpose` and step `kind` in agent runs, so the rest of each body is checked at compile time.
- [x] 6.4 Test `/me` without a session user and record its change from 400 to 500.
- [x] 6.5 Assert the `sendValidated` body type with `expectTypeOf` and document why it uses the schema output.
- [x] 6.6 Archive the change with Antonio's confirmation (D74).
