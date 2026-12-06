---
change_id: expose-order-ownership
date: 2026-12-05
status: in-progress
owners: [Bruno Rodrigues]
tags: [orders, authorization, api-contract]
related_adrs: [ADR-0012, ADR-0017]
openspec_change: openspec/changes/archive/2026-12-05-expose-order-ownership/
---

# S2-06.2 ownership of the order in the order detail

## Objective

Let the web portal know whether the signed-in user may act on an order, so it can
hide send, confirm and retry from everyone the server would refuse.

## Change made

The order detail gained a required boolean `isOwner`, computed from data the read
already loads: no extra query and no ERP call. The stored order detail now carries
the creator id to the use case; the response is built field by field and validated
against the schema, so the id is never sent. The portfolio test is shared with the
rule that decides whether the credit position is shown. No authorization check,
visibility filter or delivery code changed.

## Resulting behavior

- A SELLER who created the order, while its customer is in the seller's current
  portfolio, reads `isOwner: true`, whatever the order status, the customer's
  eligibility or credit.
- A seller reading a colleague's order reads `false`.
- A creator whose portfolio no longer holds the customer reads `false`, as item
  replacement, submit and retry answer 403 to that seller.
- MANAGER and FINANCE always read `false`.
- The seller code is read on every request, so the value follows it.
- 401, 403 and 404 answers are unchanged, and none carries `isOwner`.

## Impact

- API: additive field on `GET /api/v1/orders/{id}` only. The list and the bodies
  of create, replace, submit and retry are unchanged. `openapi.json` regenerated.
- Web: the portal already reads the field as optional.
- Security: only a boolean is exposed; no identifier or data of the creator.
- Database, environment and dependencies: no change.
- ADR evaluation: not applicable. The change is an additive, reversible response
  field that states the write ownership of ADR-0012; it chooses no new boundary,
  dependency or cross-cutting rule, and read visibility (ADR-0017) is unchanged.

## Validations executed

Node 22, pnpm 12.5.1, `VITEST_MAX_WORKERS=2`, 2026-12-05.

TDD evidence:

- Red: `pnpm exec vitest run src/modules/orders --exclude '**/*.integration.test.ts'`
  gave 12 failed, 306 passed; the integration run of
  `orders.integration.test.ts` and `orders-access.integration.test.ts` gave
  13 failed, 141 passed. The refusal assertions for 401, 403 and 404 without
  `isOwner` already passed before the change.
- Green and Refactor: the same two runs gave 318 passed and 154 passed, and
  `pnpm typecheck` finished without errors.

Full gates:

- `pnpm format:check`: "All matched files use Prettier code style!"
- `pnpm verify` (typecheck, lint, tests, architecture, specs, OpenAPI, skills):
  exit 0; 65 test files and 1407 tests passed, architecture 3 tests passed,
  specs 20 passed and 0 failed.
- `pnpm openapi:check`: exit 0.
- `pnpm test:coverage`: 65 files and 1407 tests passed; statements 94.58%,
  branches 92.07%, functions 93.43%, lines 95.65%.
- `pnpm build`: exit 0.
- `pnpm test:integration`: 32 files and 650 tests passed.
- `pnpm exec openspec validate --all --strict --no-interactive`: 20 passed,
  0 failed.
- `pnpm test:container`: not run, because delivery, migrations, health checks and
  Docker behavior did not change.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-05-expose-order-ownership/proposal.md)
- [Delta spec](../../openspec/changes/archive/2026-12-05-expose-order-ownership/specs/order-tracking/spec.md)
- [Design](../../openspec/changes/archive/2026-12-05-expose-order-ownership/design.md)
- [Tasks](../../openspec/changes/archive/2026-12-05-expose-order-ownership/tasks.md)
- [ADR-0012](../adr/0012-order-draft-ownership-and-price-snapshot.md)
- [ADR-0017](../adr/0017-order-read-visibility.md)

## Usage

Read `isOwner` from `GET /api/v1/orders/{id}` and offer send, confirm and retry
only when it is `true`. The server stays the authority.

## Implementation notes

- `isOwner: true` states ownership only. It is not a promise that a submission or
  retry succeeds: status, eligibility, credit, retry waits and the ERP write
  switch still apply.
- Submit and retry can also answer 403 to a seller who read `true`, when the live
  ERP already gives the customer to another seller that is not yet synchronized,
  or when the portfolio changes during the submission. Clients must handle that 403.
