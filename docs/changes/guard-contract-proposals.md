---
change_id: guard-contract-proposals
date: 2026-12-11
status: in-progress
owners: [Kaio Barros]
tags: [contracts, ai, security, rn-10]
related_adrs: [ADR-0043]
openspec_change: openspec/changes/guard-contract-proposals/
---

# IA-04 Safeguards of the contract proposal

## Objective

A contract read by the AI is paid once, limited per user, traceable when it
fails, flagged when it carries instructions and never confirms a notice the
manager did not send.

## Change made

- Reservation per document (`contract_proposal_claims`).
- The proposal request counts in the hourly limit of paid analyses only when
  it is about to pay a read; reopening a stored proposal does not count.
- Failure log with category; budget refusal says the AI limit was reached.
- `maliciousInstruction` on the proposal and the fixed governance step.
- `noticeDays` required at confirmation when it was read.
- `pnpm triage:contracts-eval` compares recorded readings with an answer sheet.

## Resulting behavior

- 409 `contract-proposal-in-progress` while another instance reads the PDF.
- 429 when the hourly limit of paid analyses is spent.
- 422 when a proposal has a notice and the confirmation does not send it.
- A proposal made before the flag reads as `maliciousInstruction: false`.

## Impact

Two additive migrations. A client that omits `noticeDays` for a proposal with a
notice now gets 422. The web requires `maliciousInstruction`, so publish the API
first. The error of a run that spent its reservation now says so, for the log of
this module; other callers see the same error as before.

## Validations executed

| Command                                   | Result                                  |
| ----------------------------------------- | --------------------------------------- |
| `pnpm format:check`                       | passed                                  |
| `pnpm typecheck`, `pnpm lint`             | passed                                  |
| `pnpm test:architecture`                  | passed                                  |
| `openspec validate --all --strict`        | 39 passed                               |
| `pnpm openapi:check`, `pnpm skills:check` | passed                                  |
| unit tests with coverage                  | 2152 passed, 1 expected fail, 93% lines |
| `pnpm build`                              | passed                                  |
| integration tests, in six shards          | 52 files passed                         |
| `pnpm test:container`                     | smoke test passed                       |

The tests ran with two workers (unit) and in shards (integration) for lack of
memory on the machine. After the review fixes, the integration run was repeated
for the triage, contract and AI run files (191 passed). No real model was called.

## Related artifacts

- `openspec/changes/guard-contract-proposals/`
- [ADR-0043](../adr/0043-reserve-the-contract-proposal-and-confirm-the-notice.md)

## Usage

`pnpm triage:contracts-eval` with `CONTRACT_EVAL_ANSWERS` and
`CONTRACT_EVAL_READINGS` set; the formats are in
`scripts/contract-eval-*.example.json`.

## Implementation notes

Excerpt verification and confirmation after the PDF expired wait for a decision.
The human answer sheet and a paid run are pending.
