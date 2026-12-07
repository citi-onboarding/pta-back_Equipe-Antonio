---
change_id: propose-contract-from-triage
date: 2026-12-07
status: in-progress
owners: [Kaio Ruan]
tags: [contracts, document-triage, ai]
related_adrs: [ADR-0024]
openspec_change: openspec/changes/propose-contract-from-triage/
---

# Propose contract terms for manager confirmation

## Objective

Let a manager review PDF-backed contract terms before any extracted value can create a contract or affect a notice deadline.

## Change made

- Added a `contract_proposals` table for extracted terms, bounded source excerpts, status and decision metadata. The triage ID and original customer code remain snapshots so an old PDF or customer record can be removed without erasing the decision and re-enabling legacy import.
- Added governed `contract_extraction` structured output without write tools. The server calculates an end date stated in months by clamping the target anniversary to the last day of its month and subtracting one day.
- Added manager-only routes to request, read, confirm and discard proposals. Confirmation checks the final customer and terms, then creates a contract and marks the proposal confirmed in one transaction. The legacy import shares an advisory lock with confirmation and refuses writes after any confirmed proposal.
- Added `renewed_automatically` to the contract situation when a contract with automatic renewal has passed its recorded end date.

## Resulting behavior

- Repeating a request for the same triaged PDF returns its pending proposal. Missing terms remain empty, and each populated term carries a source excerpt.
- Only confirmation writes to `contracts`; the manager can correct the customer and terms, and must choose a single payment term if the PDF has several. A missing notice period defaults to 30 days at confirmation.
- Discarding creates no contract. A repeated decision fails with 409. An invalid date, notice interval or duplicate number is rejected.
- An automatically renewed contract appears as “Renovado automaticamente” after its recorded end date; no new end date is inferred.

## Impact

- The API has four proposal operations and a new contract situation value. The sibling web change `show-renewed-contract-situation` accepts and displays the new value.
- The migration only creates a table; existing contract rows and deadlines are unchanged. AI output and PDF excerpts are not logged.
- A proposal does not grant authority to create a contract. Every write route requires MANAGER.

## Validations executed

- `pnpm test:integration`: 34 files, 844 tests passed against PostgreSQL, including proposal decisions and the existing dashboard tests.
- `pnpm verify`: typecheck, lint, unit tests, architecture, strict OpenSpec validation, OpenAPI and skills checks passed after the isolated integration run.
- `pnpm format:check`, `pnpm build` and `pnpm test:coverage`: passed after the final foreign-key removal; coverage ran 1,649 tests with 93.23% statement coverage.
- `git diff --check`: passed after regenerating the Prisma client.

## Related artifacts

- [Proposal](../../openspec/changes/propose-contract-from-triage/proposal.md), [design](../../openspec/changes/propose-contract-from-triage/design.md), [tasks](../../openspec/changes/propose-contract-from-triage/tasks.md) and the delta specifications in the same OpenSpec change.
- [ADR-0024](../adr/0024-contract-extraction-and-human-confirmation.md).

## Usage

A manager requests a proposal for an already triaged contract PDF through `POST /api/v1/document-triage/:id/contract-proposal`, reviews it with `GET /api/v1/contract-proposals/:id`, and sends corrected final fields to `POST /api/v1/contract-proposals/:id/confirm` or discards it through `/discard`.

## Implementation notes

The card example's stated deadline for a 45-day notice before 2028-03-04 differs by one day from the existing S2-15 rule. The implementation follows `ends_on - notice_days`, which yields 2028-01-19. Paid AI evaluation requires Antonio's approval and was not run.
