---
change_id: guard-contract-proposals
date: 2026-12-11
status: in-progress
owners: [Kaio Barros]
tags: [contracts, ai, security, rn-10]
related_adrs: [ADR-0039]
openspec_change: openspec/changes/guard-contract-proposals/
---

# IA-04 Safeguards of the contract proposal

## Objective

A contract read by the AI is paid once, limited per user, traceable when it
fails, flagged when it carries instructions and never confirms a notice the
manager did not send.

## Change made

- Reservation per document (`contract_proposal_claims`).
- The proposal request counts in the hourly limit of paid analyses.
- Failure log with category; budget refusal says the AI limit was reached.
- `maliciousInstruction` on the proposal and the fixed governance step.
- `noticeDays` required at confirmation when it was read.
- `pnpm triage:contracts-eval` compares recorded readings with an answer sheet.

## Resulting behavior

- New 409 `contract-proposal-in-progress`, 429 and 422 on the notice.
- Two additive migrations. Publish the API before the web.

## Verification

The commands and results are in the pull request.

## Follow-up

Excerpt verification and confirmation after the PDF expired wait for a decision;
the human answer sheet and a paid run are pending.
