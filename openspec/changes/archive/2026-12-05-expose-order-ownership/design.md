## Context

Writing an order (item replacement, submit, retry) requires a SELLER with a seller code who created the order and whose current portfolio holds its customer. Reading is wider (ADR-0017): MANAGER and FINANCE read every order, and a seller also reads own creations after the customer left the portfolio. See proposal.md for the motivation.

## Goals / Non-Goals

**Goals:**

- State the write ownership in the detail read from data the read already loads.

**Non-Goals:**

- Changing the write checks, or promising that a send will succeed.

## Decisions

- **Computed in the read use case from the read scope.** The reader owns the order when the scope is a seller scope, the order's creator is that user and the customer's current seller code is the user's. The portfolio test is the one that already decides whether the credit position is shown, shared rather than restated. Rejected: calling the write guard from the read (it throws 403 and queries the database again), and computing it in the web (it would need the creator's identity).
- **The creator id stays server side.** The stored order detail carries it to the use case; the response is built field by field and validated against the schema, which does not declare it.
- **Required boolean on the detail schema only.** The create and replace bodies and the list do not change. Rejected: an optional field, which would let a forgotten value pass unnoticed.
- **No ADR.** An additive, reversible field that exposes an existing rule (ADR-0012 and ADR-0017 stay as they are).
- **Contract compatibility:** additive; the web already reads the field as optional. No migration.

## Risks / Trade-offs

- [Read and write criteria drift apart] → an integration test compares `isOwner` with the real answers of replace, submit and retry for the same users.
- [The creator id leaks into the response] → tests assert the exact key set and that the body lacks the id.
- [`isOwner: true` is not a promise that a send succeeds: submit and retry also answer 403 when the live ERP already gives the customer to another seller, or when the portfolio changes during the submission] → accepted; the server stays the authority and the web handles the 403. Recorded as a limit in the change document.
