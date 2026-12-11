## 1. SDD

- [x] 1.1 Update the active customer-refresh delta, review both deltas and obtain independent Portão 1.

## 2. Red

- [x] 2.1 Remove `.fails` from S3-38-A1 and observe the missing fourth page assertion.
- [x] 2.2 Update the ERP client and customer-refresh tests for four pages and deadline failure; observe their relevant assertions fail.

## 3. Green

- [x] 3.1 Remove the fixed page cap while keeping `readAllPages` and the shared deadline; make the narrow tests pass.

## 4. Refactor

- [x] 4.1 Remove obsolete cap references, rerun the affected tests and preserve client compatibility.

## 5. Consolidation

- [x] 5.1 Run the applicable format, verify, coverage, build and integration gates, plus strict OpenSpec validation.
- [x] 5.2 Write the change summary and ADR for the changed read limit; document that both deltas must merge together.
- [x] 5.3 Obtain independent Portão 2 and prepare a local PR body and separate commit.
