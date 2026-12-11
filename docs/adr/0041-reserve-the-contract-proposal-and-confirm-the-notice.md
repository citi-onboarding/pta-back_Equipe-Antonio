---
title: ADR-0041
status: proposed
date: 2026-12-11
owners: [Kaio Barros]
tags: [contracts, ai, security, rn-10]
supersedes: null
superseded_by: null
---

# 0041: Reserve the contract before paying for its proposal, and confirm the notice that was read

## Context

Proposal requests of one document were serialized only inside one process
(S3-39), so two instances could pay two reads. Under ADR-0027, a confirmation
without `noticeDays` applied the extracted notice, so a manager could confirm a
notice they never sent.

## Decision

A request that may call the model first inserts a row in
`contract_proposal_claims`, then looks for a stored proposal again. The row is
deleted in the transaction that stores the proposal, or when the read fails.
Another instance answers 409 `contract-proposal-in-progress`. A row older than
8 × the model timeout plus 5 minutes is taken over, and the old token can no
longer create. The factor is the one of the order draft; a contract read makes
fewer calls, so it is conservative.

When the proposal has `noticeDays`, confirmation requires it in the body. This
replaces ADR-0027 for that case; 30 days still apply when none was read.

## Consequences

### Positive

- One paid read per document across instances.
- The saved notice is always one the manager sent, or the stated default.

### Negative

- A process that dies while reading blocks that document until the takeover time
  (about 21 minutes with the default timeout).
- A client that omits `noticeDays` for a proposal with a notice now gets 422.

## Alternatives considered

### Keep only the in-process queue

Does not hold with more than one instance.

### An advisory lock held during the model call

Would keep a database transaction open for minutes.

## References

- `openspec/changes/guard-contract-proposals/`
- [ADR-0027](0027-contract-extraction-and-human-confirmation.md)
- [ADR-0026](0026-draft-orders-from-pdf-lines.md)
