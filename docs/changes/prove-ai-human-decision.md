---
change_id: prove-ai-human-decision
date: 2026-12-10
status: in-progress
owners: [Bruno Rodrigues]
tags: [contracts, orders, ai, security, rn-10]
related_adrs: [ADR-0041]
openspec_change: openspec/changes/prove-ai-human-decision/
---

# S3-39 AI proposes and a person decides

## Objective

Prove that nothing read from a PDF is saved or sent without a person, and close S3-39-A1 (two paid analyses for one document) and S3-39-A2 (an unreviewed PDF draft sent to the ERP).

## Change made

- Integration tests for simultaneous and repeated contract decisions, the manager choosing another customer, and a rejected PDF draft asked for again.
- Proposal requests of one document queue inside the server process; the database transaction is not held across the model call.
- The submission of an order with lines to review requires `reviewConfirmed: true`; the import-line read is injected by the application.

## Resulting behavior

- Two simultaneous proposal requests of a document answer the same proposal after one analysis. If the first fails, the second runs its own.
- Submitting an order with a metre item, an item marked for review or an unmatched PDF line without the confirmation answers 422 `order-review-required`; no ERP request is made and the order stays DRAFT.
- With order submission turned off, the answer is the submission-unavailable 503 before the review check (review fix 70.8).
- Orders with nothing to review are submitted as before.

## Impact

- API: `POST /api/v1/orders/{id}/submit` gains the optional `reviewConfirmed` and one problem type; `openapi.json` regenerated.
- The web must send the field before such orders can be sent, and the previous API rejects it with 400: deploy both together.
- No migration, no new log content.

## Validations executed

- Red: T10 without `it.fails` failed with the analyzer called 2 times instead of 1. T11 without `it.fails` answered `200 {"status":"SENT"}` with 1 ERP POST. T15 failed without the fix (3 analyzer calls instead of 2).
- `pnpm format:check`: all files formatted.
- `pnpm verify`: exit 0; typecheck and lint clean; 2109 unit tests passed and 1 expected failure (S3-35-A3); `openspec validate --all --strict` 37 passed; OpenAPI and skills checks passed.
- `pnpm test:integration` on the orders module and the order draft, human gate, order access, access matrix and contract proposal files: 865 passed, 1 expected failure (S3-35-A3), 4 skipped.
- Coverage, build and the full integration suite: left to CI.

## Related artifacts

- Proposal, specs, design and tasks in `openspec/changes/prove-ai-human-decision/`.
- [ADR-0041](../adr/0041-confirm-the-line-review-at-submission.md).

## Usage

Send `{"reviewConfirmed": true}` to the submit route after the seller reviews the marked lines.

## Implementation notes

- The queue is per server process: with more than one instance the unique key still returns one proposal, but two analyses could be paid.
- Orders already CREDIT_BLOCKED or AWAITING_FINANCE are approved without the check.
- A discarded proposal still cannot be proposed again (unchanged). A warning when leaving the contract page without saving would be a web spec change (not done).
