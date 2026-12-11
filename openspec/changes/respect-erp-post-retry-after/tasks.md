## 1. SDD

- [x] 1.1 Finalize the order-delivery and active return-to-draft contracts and obtain independent Portão 1.

## 2. Red

- [x] 2.1 Remove `.fails` from S3-38-A3 and add a manual retry at the advertised boundary, across instances, with no premature ERP read or POST.
- [x] 2.2 Add ERP client and repository tests for full header parsing, invalid header fallback, atomic persistence, and conditional claim.
- [x] 2.3 Add a return-to-draft integration test proving that the wait cannot be bypassed.

## 3. Green

- [x] 3.1 Add the nullable migration and generated Prisma client field.
- [x] 3.2 Carry the 429 wait from ERP response to the fenced SEND_ERROR write and enforce it before retry and return.

## 4. Refactor

- [x] 4.1 Keep retry-window calculation shared and remove obsolete comments; rerun narrow tests.

## 5. Review corrections (plan 07, 2026-12-11)

- [x] 5.0.1 Cap the stored wait at 24 hours (D1 of Antonio), after the year-9999 check; unit and integration tests at the cap.
- [x] 5.0.2 Say the minutes left in the 409 detail when more than one minute remains; regenerate OpenAPI.

## 6. Consolidation

- [x] 6.1 Update OpenAPI descriptions, ADR, API contract and change summary.
- [x] 6.2 Run affected integration, migration, format, verify, coverage, build and strict OpenSpec gates.
- [x] 6.3 Obtain independent Portão 2, prepare a local PR body and commit A3 separately.
