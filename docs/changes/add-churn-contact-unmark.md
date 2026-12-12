---
change_id: add-churn-contact-unmark
date: 2026-12-11
status: in-progress
owners: []
tags: [churn-risk, portfolio]
related_adrs: []
openspec_change: openspec/changes/add-churn-contact-unmark/
---

# Unmark a churn contact

## Objective

Let a seller or the manager undo a contact mark on a churn-risk customer for every user, instead of only in one browser.

## Change made

- `DELETE /api/v1/churn-risk/{customerCode}/contact` clears every shown mark of the customer and answers `200` with `contactedAt: null`.
- An additive migration adds `cleared_at` and `cleared_by` (both nullable) to `churn_contacts`. The unmark fills them; the list reads only marks with `cleared_at` null.
- The portfolio check and the clear run in one statement, like the mark.

## Resulting behavior

- A seller unmarks a customer of the own portfolio; the manager unmarks any customer. The marks of every user stop being shown and stay stored.
- Unmarking a customer with nothing marked answers `200` with the same body.
- An unknown code, another seller's customer and a seller without a code get the mark's `404` body, and nothing is cleared.
- `FINANCE` and `ADMIN` get `403`; no session gets `401`.
- A mark recorded after the unmark is shown again.

## Impact

- API: one new operation; the existing operations are unchanged.
- Database: additive, nullable columns; existing marks stay shown.
- Monitoring metrics: unchanged; they still count every stored mark, including one cleared later.
- Rollback: an older API ignores the new columns, so cleared marks would show again; no data is lost.

## Validations executed

- `pnpm vitest run src/modules/churn-risk src/app/churn-risk-contract.test.ts`: passed.
- `pnpm exec openspec validate add-churn-contact-unmark --strict`: valid.
- Integration (`src/app/churn-risk-access.integration.test.ts` T18 and T19, `access-matrix.integration.test.ts`, `churn-risk-schema.integration.test.ts`), typecheck, lint, coverage and build: in CI on the pull request.

## Related artifacts

- Proposal: `openspec/changes/add-churn-contact-unmark/proposal.md`
- Specification: `openspec/changes/add-churn-contact-unmark/specs/churn-risk-list/spec.md`
- Design: `openspec/changes/add-churn-contact-unmark/design.md`
- Tasks: `openspec/changes/add-churn-contact-unmark/tasks.md`
- ADR: Not applicable

## Usage

Call `DELETE /api/v1/churn-risk/{customerCode}/contact` with a seller or manager session and no body.

## Implementation notes

A risk cycle that clears marks automatically is out of scope.
