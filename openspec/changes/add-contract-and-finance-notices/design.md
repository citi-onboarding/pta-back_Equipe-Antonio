## Context

The contract list computes renewal situations on read using one Recife civil day. The finance approval repository reads the current status and the latest transition into AWAITING_FINANCE. The sales dashboard demonstrates app-layer composition and role-scoped reads.

## Goals / Non-Goals

**Goals**

- Share the contract situation calculation and capture a single time per notices request.
- Restrict data at the source and publish one executable JSON contract to both clients.

**Non-Goals**

- Persistence, a migration, or changes to order approval, ERP behavior and existing route shapes.
- New portal or mobile navigation and a holiday calendar.

## Decisions

- Reuse the contract description function for the list and notices. The effective window applies to the existing deadline, so the contractual notice period and expiry precedence still come from the contract module. A second formula in notices would allow the list and feed to diverge.
- Inject narrow readers from `src/app/create-notices-http.ts` into the notices module. Dispatch by role before invoking any reader. For SELLER, use the authenticated user ID and compare the usable current seller code with the customer's current seller code in the same database read. Filtering already-retrieved contract rows would widen data access.
- Give notices a focused finance read of current waiting orders and the latest matching history entry by status-change ID. Read these consistently. Reusing the full queue response would compute unrelated credit and receivable data. Sanitize a missing transition or storage error before it reaches logging.
- Use `todayInRecife` for the shared request day and the transition's civil date. Count complete weeks in constant time and inspect only the remaining days. Add weekday arithmetic to the shared calendar without altering other calendar helpers.
- Use one Zod schema for response validation and generated OpenAPI. Sort with stable IDs internally and project only public fields. Use trusted relative paths, encoded item segments, and the approved seller fallback. Follow existing problem handling for auth and unexpected errors.

## Risks / Trade-offs

- A changed seller assignment can leak notices if an unscoped reader or a session-cached seller code is used. Exercise current assignment, reassignment, invalid codes, and role separation against PostgreSQL.
- Time-zone boundaries and multiple queue entries can hide or surface notices too early. Exercise the Recife midnight, latest-history selection, weekend intervals, future entries, and contract thresholds.
- A shared endpoint fails as a whole if a permitted source fails. Returning partial notices would make missing operational work look like an empty result.

## Migration Plan

Deploy the backend before S3-10 and S3-11 consume the new operation. Regenerate the OpenAPI artifact with the runtime schema. The application change can be rolled back without restoring data or changing database history. Consumer rollout must account for the endpoint being unavailable after a backend rollback.
