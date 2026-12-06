---
title: ADR-0022
status: accepted
date: 2026-12-05
owners: [Bruno Rodrigues]
tags: [orders, credit, authorization, audit, security]
supersedes: null
superseded_by: null
---

# 0022: Only FINANCE or MANAGER sends an order above the limit, in one recorded step

## Context

An order above the available credit never reaches the ERP without financial approval (RN-03), and every status change keeps its date, time and user (RN-12). S2-07 makes the portal decide who can give that approval. The client named the finance lead and, in his absence, the sales manager; there is no board role (kickoff of 2026-11-25, decision of Antonio on 2026-11-30). ADR-0019 stores `CREDIT_BLOCKED` only for a block by the limit alone, ADR-0021 keeps one path to the ERP, and ADR-0017 identifies MANAGER and FINANCE in the history by role.

## Decision

- FINANCE and MANAGER approve or reject through one queue. Only the owning seller forwards. ADMIN has no part. Nobody approves an order they created, whatever their role is now. There is no approval ceiling; a board decision is recorded by the approver as the free text "who authorized".
- Only a `CREDIT_BLOCKED` order can be forwarded, so an order blocked for an overdue title or a customer that is not active can never be approved.
- **D1.** The customer is read from the ERP again only at approval: blocked, inactive, overdue or missing refuses it. The credit limit is not rechecked, because exceeding it is what is approved.
- **D2.** The creator must still be a seller holding the customer, in the portal and in the ERP, because only the creator can retry a failed send.
- **D3.** The ERP prices prevail, as in every delivery; the answer says the values changed.
- **D4.** `AWAITING_FINANCE`, `APPROVED` and `SENDING` change in one transaction with both history entries, under the same row locks as a submission, and then the single sender of ADR-0021 runs with the order id as key. No committed `APPROVED` state exists. The internal approved send and its claim source are removed.
- **D5.** The queue figures are computed on read from synchronized data: limit minus unpaid receivables minus the other orders in transit (ADR-0019), without the ERP.
- **D6.** The history keeps the user id and shows MANAGER and FINANCE by role, not by name.
- **D7.** The justification and the rejection reason have 10 to 500 characters and, with "who authorized" (up to 120), are kept as history notes. No column or migration is added.

Future changes must keep: the approval claim and its history atomic, the customer row lock in that transaction, no amount read from the request and the texts out of the logs.

## Consequences

### Positive

- Every order above the limit has a recorded approver, time and, when given, authorizer.
- A repeated or concurrent approval cannot send twice, and no approved order can be stranded unsent.
- A concurrent submission of the same customer counts the approved order.

### Negative

- The sent total can be higher than the one finance saw (D3).
- A send that fails after approval leaves `SEND_ERROR`, which only the owning seller retries, without a limit check.
- A product the ERP refuses returns the order to `DRAFT`; the approval is spent and the order must be submitted and forwarded again.
- The history cannot name the approver until users have names.
- The justification and reason are free text visible to everyone who can read the order, including a former seller who created it (ADR-0017).
- Queue figures use data up to one hour old and are today's, not those of the block.
- A title that turns overdue between the recheck and the post is not seen.

## Alternatives considered

### Commit APPROVED, then claim it for sending

A crash between the two steps would leave an approved order that no route can send.

### Recheck the limit or ask finance to confirm new prices

The limit is already known to be exceeded, and a second confirmation would stall the order for a difference the ERP decides anyway.

### Store the justification and authorizer in new columns

The history already records the text together with who wrote it and when.

## References

- [OpenSpec change](../../openspec/changes/archive/2026-12-05-finance-credit-approval/)
- [Change summary](../changes/finance-credit-approval.md)
- [ADR-0017](0017-order-read-visibility.md), [ADR-0019](0019-confirm-prices-before-order-handoff.md), [ADR-0021](0021-erp-order-write-boundary.md)
