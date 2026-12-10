## 1. SDD

- [x] 1.1 Write the delta specs for customer-lookup, order-draft, order-delivery and credit-approval, and align the unarchived changes that modify the same requirements (preserve-former-seller-history, return-orders-to-draft, add-order-pdf-draft).

## 2. TDD

- [x] 2.1 Red: the permission matrix compares status, type, title and detail; new rows for `POST /orders` and the document order draft; the transferred-draft test expects 403 on every write; unit tests for read-based refusals.
- [x] 2.2 Green: `loadOwnOrder` and the return to draft read the customer once and answer 404 or 403 by read access; `draftableCustomer` answers 404 outside the current portfolio; the customer record answers 404.
- [x] 2.3 Refactor: remove `customerExists` from both repositories and their tests.

## 3. Contract and documentation

- [x] 3.1 Update the OpenAPI descriptions and regenerate `openapi.json`.
- [x] 3.2 Write ADR-0036 and mark the superseded parts of ADR-0007, ADR-0012 and ADR-0017.
- [x] 3.3 Write `docs/changes/hide-foreign-portfolio-existence.md` and run `openspec validate --strict`.
