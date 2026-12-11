## Why

A contract proposal can pay two model reads across server instances, has no
per-user limit, fails without a trace, ignores instructions hidden in the PDF
and lets a manager confirm a notice period they never sent (IA-04, contracts).

## What Changes

- A durable reservation per document: one paid read at a time, across instances.
- The proposal request shares the hourly per-user limit of paid analyses.
- A failed extraction logs a category, status and provider request id.
- The extraction reports instructions found in the document; the proposal keeps
  the flag.
- **BREAKING**: confirming a proposal whose notice was read requires `noticeDays`.
- An offline command compares recorded contract readings with a human answer
  sheet.

## Capabilities

### New Capabilities

### Modified Capabilities

- `contract-proposals`: reservation, limit, failure log, instruction flag,
  explicit notice and local evaluation (added requirements).

## Impact

- API: new field `maliciousInstruction`; new 409 `contract-proposal-in-progress`,
  429 and a 422 on confirmation.
- Database: additive table `contract_proposal_claims` and column
  `contract_proposals.malicious_instruction`.
- Security: no document text in logs; the flag blocks nothing and decides nothing.
- Documentation: ADR-0039 (replaces ADR-0027 for the notice), change document.

## Out of scope

Excerpt verification and text extraction, confirmation after the PDF expired,
automatic renewal, legacy import, own OCR, editing a saved contract, ERP writes.
