---
title: ADR-0019
status: proposed
date: 2026-12-01
owners: [Alam Guilherme Tavares Menezes]
tags: [orders, credit, erp, security]
supersedes: null
superseded_by: ADR-0039 (three-page read limit only)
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
  history together. Status notes never carry credit figures: system
  transitions store no note. The seller receives the figures in the 409.
- Only a block whose single reason is `CREDIT_LIMIT` becomes CREDIT_BLOCKED.
  Any other set of reasons keeps DRAFT and returns all of them, before any
  price preview. A customer missing in the ERP is the same blocked 409 with
  `CUSTOMER_NOT_FOUND` and `credit: null`.
- RN-01 (changed): available credit = ERP limit − unpaid titles since
  2026-10-01 − orders in transit. An order in transit is another order of the
  same customer in SENDING, SENT, APPROVED or SEND_ERROR whose ERP order number
  is empty or is not the `pedidoErp` of a title read. The decision runs inside
  the transaction: the customer row is locked with `FOR NO KEY UPDATE` and a
  separate statement sums the orders in transit, so two submissions of the
  same customer run one after the other.
- RN-15 (changed): at most 4 ERP reads per submission (the customer and up to
  3 pages of 50 titles), each with the ADR-0003 retry, within 15 seconds. More
  than 3 pages answers 503 instead of deciding with a cut list. _Replaced on 2026-12-11 by ADR-0039: every
  valid page is read within the same 15-second deadline._
- A sender failure after the commit stores SEND_ERROR and answers 503
  `order-send-failed`. A seller submits at most 10 orders per minute.
- S2-05 takes the committed SENDING order by UUID and receives the initiating
  user ID. It owns ERP creation, idempotency and recovery. ADR-0012's existing
  draft ownership, price storage, edit rules and order states still apply.

## Consequences

### Positive

- Credit validation, price consent and the sender use the same stored total.
- Confirmation survives requests served by different app instances.
- Status history records which seller submitted the order, and its notes
  stay free of credit figures for readers who may no longer see the customer.
- Every CREDIT_BLOCKED order is a limit-only block, ready for financial
  approval.

### Negative

- All app instances must use the same dedicated signing key. Rotating it
  requires sellers with a pending quote to request a fresh one.
- A price change between preview and confirmation adds another confirmation.
- S2-05 must be configured before submission can hand off orders. S2-05 also
  owns recovery when an order stays SENDING because even SEND_ERROR could not
  be stored.
- Finance does not see the credit figures of the moment of the block.
- A portal order stays discounted until the ERP creates a title for it. If the
  ERP never does, the customer loses that credit; S2-05 checks this in its
  rehearsal.
- A customer with more than 150 titles since 2026-10-01 cannot submit.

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
- [OpenSpec design](../../openspec/changes/archive/2026-12-03-validate-order-submission/design.md)
