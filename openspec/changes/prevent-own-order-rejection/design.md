## Context

See `proposal.md`. Approval already checks `createdByUserId` before changing an order. Rejection checks the status but not creator ID, so a creator promoted to FINANCE can reject an own order.

## Goals / Non-Goals

**Goals:** Apply the existing creator separation to rejection, with a 403 before any write.

**Non-Goals:** Change the role matrix, the reason contract, status transitions, approval behavior, or database schema.

## Decisions

Add the creator check to the rejection service after its existing AWAITING_FINANCE status check and before the write, using the same immutable creator ID as approval. This preserves the existing 409 for non-waiting orders. Keep the approval-specific error detail for approval; return a rejection-specific 403 detail from the new branch. A database constraint was considered but is unnecessary for this local authorization check because order creator identity is immutable and the service owns the decision before the write.

## Risks / Trade-offs

- A user who is not FINANCE or MANAGER must still be refused by the route before request validation → Existing role tests stay in place.
- A creator could change role while the request runs → The session role and immutable creator ID are read under the established request pattern; broader role revocation belongs to the separate permission scope.

## Migration Plan

No migration. Deploy the server change; rollback is the previous commit, restoring the prior rejection behavior.
