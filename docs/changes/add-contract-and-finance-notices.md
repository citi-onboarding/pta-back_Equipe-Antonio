---
change_id: add-contract-and-finance-notices
date: 2026-12-08
status: in-progress
owners: [Alam Guilherme Tavares Menezes]
tags: [contracts, finance, notices]
related_adrs: [ADR-0031]
openspec_change: openspec/changes/add-contract-and-finance-notices/
---

# S3-09: Contract and finance notices

## Objective

Give the portal and mobile app an authenticated read for renewal deadlines and orders that have stayed in the finance queue.

## Change made

Added `GET /api/v1/notices` with a shared Zod response schema and generated OpenAPI. The contract list and notices share the renewal deadline and situation calculation. The seller read constrains current customer assignment in the database query. The finance read checks current order status and the most recent recorded queue entry in the same database snapshot.

## Resulting behavior

- The warning window is 60 calendar days above BRL 50,000.00 in minimum monthly contract volume. The configured window applies at and below the threshold.
- Managers see both sources. Finance users see only eligible waiting orders. Sellers see only contract notices for the customers currently assigned to them.
- An order appears after more than one weekday in the queue. The order and contract calculations use the same Recife civil date for each response.
- The feed delivers Portuguese text, relative links, and ISO civil dates, sorted by reference date, kind, and source ID.

## Impact

The route is additive and supports S3-10 and S3-11. It writes no business records, requires no migration, and sends no requests to the ERP. Rollback is an application rollback. Consumer rollout must allow for the endpoint being unavailable during a rollback.

## Validations executed

- `pnpm format:check` passed.
- `pnpm verify` passed on Node.js 22.23.2, including 1,716 unit tests, three architecture tests, strict OpenSpec validation (24 items), the generated OpenAPI check, and the skills check.
- `pnpm test:coverage` passed on Node.js 22.23.2 with 93.91% lines and 90.09% branches.
- `pnpm build` passed on Node.js 22.23.2.
- `pnpm test:integration` reported 36 of 37 suites passed and 876 tests passed before a Vitest worker exited unexpectedly. The affected `orders-access.integration.test.ts` passed all 61 tests on a targeted retry with Node.js 22.23.2.
- `pnpm exec vitest run --config vitest.integration.config.ts src/app/notices-access.integration.test.ts` passed all four targeted PostgreSQL tests on Node.js 22.23.2.
- Independent static Gate 2 re-review passed after the link fallback and coverage findings were addressed.

## Related artifacts

- [Proposal](../../openspec/changes/add-contract-and-finance-notices/proposal.md)
- [Operational notices specification](../../openspec/changes/add-contract-and-finance-notices/specs/operational-notices/spec.md)
- [Contract deadlines delta](../../openspec/changes/add-contract-and-finance-notices/specs/contract-deadlines/spec.md)
- [Design](../../openspec/changes/add-contract-and-finance-notices/design.md)
- [Tasks](../../openspec/changes/add-contract-and-finance-notices/tasks.md)
- [ADR-0031](../adr/0031-scope-operational-notices.md)

## Usage

Call `GET /api/v1/notices` with the existing bearer session. The response contains `asOf` and `notices`. Use the supplied relative path to open the destination.

## Implementation notes

The seller path falls back to `/clientes` for a customer code that cannot resolve to its own detail page. The OpenSpec change is active. The contributor opens the PR against `develop`, and Antonio reviews and merges through the task workflow.
