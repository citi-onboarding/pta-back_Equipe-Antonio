## Context

A proposal request checks for a stored proposal and then calls the paid model;
nothing serializes two calls. A submission never looks at `needsReview` or at
the PDF import lines.

## Decisions

- **In-process queue per document** in `createContractProposalService`, entry
  removed when it settles. Rejected: a database transaction or advisory lock
  held across the model call, which would pin a pool connection for up to the
  provider timeout. Limit: with more than one server instance the unique key
  still returns one proposal, but two analyses could be paid.
- **Review confirmed at submission, not stored** (ADR-0041). Rejected: refusing
  while a metre item exists, because nothing can mark a line as reviewed, so
  every metre order would be unsendable.
- The import-line read is a **required** dependency of the orders service,
  injected by `src/app` (ADR-0026), so a missing injection cannot silently skip
  the check.

## Risks

- Orders already CREDIT_BLOCKED or AWAITING_FINANCE at deploy time are approved
  without the check. Accepted.
- The web cannot send an order that needs review until it sends the new field,
  and the old API rejects the field with 400: deploy both together.
