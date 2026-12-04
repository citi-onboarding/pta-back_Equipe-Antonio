---
title: ADR-0019
status: proposed
date: 2026-12-01
owners: [Alam Guilherme Tavares Menezes]
tags: [orders, credit, erp, security]
supersedes: null
superseded_by: null
---

# 0019: Confirm prices before order handoff

## Context

Complements ADR-0012 (draft rules stay valid).

ADR-0012 defines server-owned draft prices, DRAFT-only editing and auditable
order states. It assigns submit-time repricing to S2-05. S2-04 owns the credit
decision and seller consent at submission. That decision must use the same
price and total the seller confirmed and the sender will receive.

## Decision

- S2-04 recalculates the total from persisted quantities and the current
  synchronized ERP list prices. When prices change, the route displays the
  changes and total and returns an opaque `Order-Price-Quote`. A confirmation
  must include the current quote. A further change requires confirmation of a
  fresh quote.
- The server signs the quote with a dedicated key. It binds the seller, order,
  draft revision, items, prices and total. Each confirmation checks ERP credit
  and eligibility again.
- The portal rechecks the local portfolio, draft and active product data
  inside the database transaction. It commits the selected prices, status and
  history together. A credit-limit block stores its reasons and credit
  figures in the history. Finance can distinguish limit-only blocks from
  orders that also failed other eligibility checks.
- S2-05 takes the committed SENDING order by UUID and receives the initiating
  user ID. It owns ERP creation, idempotency and recovery. ADR-0012's existing
  draft ownership, price storage, edit rules and order states still apply.

## Consequences

### Positive

- Credit validation, price consent and the sender use the same stored total.
- Confirmation survives requests served by different app instances.
- Status history records which seller submitted the order and why credit
  blocked it.

### Negative

- All app instances must use the same dedicated signing key. Rotating it
  requires sellers with a pending quote to request a fresh one.
- A price change between preview and confirmation adds another confirmation.
- S2-05 must be configured before submission can hand off orders. S2-05 also
  owns recovery when delivery acknowledgement fails after SENDING commits.

## Alternatives considered

### Reprice in the sender

Keeping repricing in S2-05 separates it from credit and consent. If the sender
uses a newer price, the seller's acknowledgement and S2-04's credit decision
can apply to a different total from the one delivered to the ERP.

### Confirm with a boolean alone

A boolean cannot identify the prices and total the seller saw. A signed
quote binds the confirmation to that snapshot without adding database state.

## References

- [ADR-0012 — Order drafts](0012-order-draft-ownership-and-price-snapshot.md)
- [ADR-0003 — ERP integration boundaries](0003-erp-integration-boundaries.md)
- [S2-04 change summary](../changes/validate-order-submission.md)
- [OpenSpec design](../../openspec/changes/validate-order-submission/design.md)
