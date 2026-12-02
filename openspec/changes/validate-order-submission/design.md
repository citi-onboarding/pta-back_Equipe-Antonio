## Context

S2-02 introduced draft ownership, integer-cent line snapshots and audited order states. Its provisional branch head is `df80dba`, approved for local development while its PR awaits integration. ADR-0012 assigns repricing to S2-05. This design refines that boundary so consent and credit validation apply to the same prices before delivery. Existing draft reads and replacements retain their original behavior.

## Goals / Non-Goals

**Goals**

- Compose a submit use case that uses the existing ERP client and credit rules and freezes the authorized order before handoff.
- Define contracts for the seller interface, sender and financial approval consumer.

**Non-goals**

- Add a migration, a second ERP client, a financial cache, a UI or an ERP write.
- Implement retries or reconciliation of the ERP order creation in S2-04.

## Decisions

1. **Live reads.** Extend the shared ERP client with customer detail and filtered titles. Use the direct customer schema and the existing title-page schema, encode the customer code, and validate returned identities. Request page 1, size 20, with the confirmed issuance cutoff. Reject inconsistent page metadata or an incomplete result. A larger page size or extra reads would rely on undocumented behavior or exceed the approved budget. Both reads fit under one 270,000 ms deadline using the injected clock. Only the shared client's ADR-0003 retry policy applies. After local authorization, a live seller mismatch is still a 403. Translate untrustworthy upstream results to a single safe 503 while retaining typed internal failures.
2. **Decision and quote.** Reuse the shared calendar, credit arithmetic and eligibility rules. Compute the effective total from persisted quantities and current active products, including overflow checks. Use a deterministic authenticated quote derived from the initiating user, order, draft revision and canonical draft and effective price data. Sign with a dedicated server-side key injected at composition so any instance can validate the quote without server-side session state or a migration. Keep the signing configuration optional for existing deployments and fail safely when submit dependencies are missing. Bind the exact shown snapshot, including a fresh acknowledgement if a presented quote is stale and prices reverted. Process required quotes before writing a credit block. Raw prices or a boolean alone would not bind consent to the shown quote.
3. **Guarded transition.** Keep live ERP reads and sender I/O outside transactions. After the reads, use a short database transaction to lock and recheck the order, the local authorization inputs and the price rows under a consistent lock order. Compare the complete checked draft and current product inputs while protected. Reuse the DRAFT write guard and verify with edit, portfolio, product-sync and competing submit races. Persist accepted price and total changes, status and history together. A failed insert rolls back every write.
4. **Consumer contracts.** S2-06 uses `Order-Price-Quote` in both directions and distinct RFC 9457 conflict types. When a write-time recheck invalidates a snapshot that is still in DRAFT, the portal returns `order-submission-stale`. The client can submit again and obtain a new preview if prices changed. The original attempt performs no additional ERP reads. S2-07 reads a JSON object in the CREDIT_BLOCKED audit note with `reasons` and `credit` containing `availableCents`, `totalCents` and `exceedsCents`. Only `["CREDIT_LIMIT"]` is a limit-only block. The S2-05 port acknowledges the committed handoff using order UUID and initiating user UUID. The sender reads the frozen items and total from that order and recognizes that it has already entered SENDING. It owns the ERP write, idempotency and recovery. The submit use case awaits acknowledgement, maps unexpected pre-acknowledgement errors safely and performs no handoff retry.

## Risks / Trade-offs

- Incomplete title data can overstate credit. Decline submission when the single response cannot prove completeness.
- Confirmation can race a draft edit, price synchronization, reassignment or another submit. Revalidate the exact database inputs under lock before any transition and test with PostgreSQL.
- The portal can commit SENDING before a handoff error. Preserve the audited state and surface a safe 500. S2-05 owns recovery.
- Reconcile this design with ADR-0012 through a new ADR that supersedes the send-time repricing decision. Preserve the remaining draft behavior and existing audit history.

## Migration Plan

No schema change. Review S2-04 on the team's S2-02 branch while S2-02 awaits integration. Recheck the diff and validation results against `develop` when S2-02 lands, before retargeting S2-04. Deploy the submit workflow with ERP credentials, the quote signing configuration and the S2-05 adapter. An installation without those dependencies declines submission without changing the order. Disable the composition on rollback and retain committed states and history for reconciliation.
