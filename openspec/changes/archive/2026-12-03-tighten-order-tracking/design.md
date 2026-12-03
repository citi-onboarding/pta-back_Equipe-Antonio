## Context

S2-08 applies the same predicate to the page and the count, but executes the two reads separately. The service rejects a missing seller code and accepts an empty string.

## Goals / Non-Goals

- Keep each list response internally consistent and reject an empty portfolio identity.
- Preserve the existing HTTP response shapes, query validation precedence, and seller matching rules.
- Leave cross-request pagination and user provisioning unchanged.

## Decisions

- Use the existing ERP sync repository pattern of a short Prisma batch transaction at PostgreSQL `RepeatableRead`. Running both statements at the default isolation level can still observe different snapshots. This reuses the same predicate and avoids raw SQL or a change to the paging contract.
- Reject an empty seller code wherever the shared order service resolves it. Keep exact matches for nonempty codes. The seller filter still compares against the code saved when the order was created, including after a customer transfer.

## Risks / Trade-offs

- The list holds a database connection for both reads. Keep the transaction read-only and limited to the page and the count.
- Later page requests can see intervening changes. Snapshot consistency applies to one response.

## Migration Plan

No migration. Roll back by reverting the review changes.
