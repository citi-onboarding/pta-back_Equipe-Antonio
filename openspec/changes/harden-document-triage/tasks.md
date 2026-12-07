## 1. SDD

- [x] 1.1 Review the proposal, design and scenario-to-test mapping against the S3-02 task and the affected capability specs. Record the independent planning review before editing runtime code.

## 2. Red

- [x] 2.1 Write database tests for stale and active executions, boundary time, atomic rollback, concurrent admission, late writes and deleted or terminal documents.
- [x] 2.2 Write service and HTTP tests for schema mismatch, failed document state, safe logs and the ordinary 201 paths.
- [x] 2.3 Write HTTP tests for disabled 8 MB uploads, total-body overflow with and without Content-Length, authentication and existing enabled behavior.
- [x] 2.4 Add contract coverage for OpenAPI and D74. Run the narrowest tests and capture failing assertions for the defects.

## 3. Green

- [x] 3.1 Implement recovery through existing governance and transactional document updates.
- [x] 3.2 Handle internal schema failure independently and return safe 500 Problem Details.
- [x] 3.3 Add bounded disabled upload discard and bypass parsing for that path.
- [x] 3.4 Update route registration and regenerate OpenAPI. Document the 500 in D74 and record the relationship to ADR-0016. Rerun narrow tests.

## 4. Refactor

- [x] 4.1 Review lock order, stream cleanup, terminal state writes and log payloads. Rerun the relevant tests after any changes.

## 5. Consolidation

- [ ] 5.1 Run installation, format, typecheck, lint, both test suites, coverage, OpenAPI check, strict spec validation, verification and build.
- [x] 5.2 Record the evidence in the change summary and request independent diff review. Prepare the PR description with the research plan and review status.
