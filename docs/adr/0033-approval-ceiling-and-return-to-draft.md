---
title: ADR-0033
status: proposed
date: 2026-12-08
owners: [Alam Guilherme Tavares Menezes]
tags: [orders, credit, authorization, audit, erp]
supersedes: null
superseded_by: null
---

# 0033: Approval ceiling and return to draft

## Context

ADR-0022 defines the finance decision and the atomic handoff for a credit-blocked order. The business now limits approvals in the portal to excess of at most 20% of the customer's limit. The detail and finance queue also need to identify the source and calculation of their credit figures. Separately, a failed or stuck delivery can continue consuming available credit after a customer is blocked or transferred, while an ERP order created during an uncertain delivery must never be sent again from an edited draft.

## Decision

- Preserve the finance and manager roles, the creator restriction for approval, and the current ERP eligibility checks. First check the ceiling using the synchronized finance queue figures. Then use live ERP credit and count the committed in-transit orders again after the approval transaction locks the order and customer. Tie the financial decision to the forwarding event and verify that event again after acquiring the order lock. A refusal records no approval and makes no ERP order request. Rejection remains available.
- Compute credit in integer cents. Report the excess relative to a positive whole limit in basis points rounded up. Classify approval by the exact cent values. A non-positive limit has no defined percentage and is refused, even when the calculated excess is zero.
- Calculate order detail credit with other in-transit orders deducted. For the specified editable or credit-decision states, use ERP data with a five-second deadline when delivery is configured and report the source. On ERP failure, use the synchronized data.
- Allow the creator in the current portfolio to return CREDIT_BLOCKED and REJECTED. For SEND_ERROR or stale SENDING, require the current portfolio, the existing delivery wait window and a successful empty ERP search by reference. Check the original status and timestamp under the order lock and recheck the seller and customer relationship before the atomic status and history write.
- Preserve the creator and idempotency key. On recovering stale SENDING, record the SEND_ERROR transition so the next submission reconciles the reference before posting.

This decision amends the approval ceiling and recovery rules in ADR-0022. Its roles, audit requirements and delivery architecture still apply.

## Consequences

### Positive

- Direct calls to the approval endpoint enforce the same ceiling the finance queue reports.
- An in-transit order committed before the approval decision is included in that decision.
- The return frees the credit reservation and keeps the audit trail while guarding against replay after uncertain delivery.

### Negative

- A synchronized pre-check can refuse an order that more recent ERP figures would permit.
- Detail reads consume the shared ERP rate limit, at most one live read per customer per minute: the detail keeps the last read, success or failure, for 60 seconds. Submission, retry and approval always read the ERP. An ERP read failure, including 429, falls back to synchronized figures.
- Returning a transferred order releases its credit but retains its creator. Neither the former nor the current seller can edit that draft under the existing ownership rules.
- Resubmission after an edit can encounter an ERP idempotency-key conflict if the ERP already associated the same key with another request body.

## Alternatives considered

### Evaluate the ceiling only in the UI or from the synchronized queue

The approval must enforce the ceiling for direct API callers and account for deliveries committed between viewing the queue and approving.

### Treat a failed or old delivery as absent

A delivery failure can occur after the ERP created the order. The successful empty search and fenced status transition preserve the delivery reconciliation policy.

### Add a board role or reassign the creator when returning an order

Both choices change authorization and ownership outside the approved task.

## References

- [ADR-0022](0022-financial-approval-of-credit-blocked-orders.md)
- [OpenSpec proposal](../../openspec/changes/return-orders-to-draft/proposal.md)
- [Change summary](../changes/return-orders-to-draft.md)
