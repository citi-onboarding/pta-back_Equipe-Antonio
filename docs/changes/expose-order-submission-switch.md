---
change_id: expose-order-submission-switch
date: 2026-12-06
status: done
owners: [Antonio]
tags: [orders, erp, api-contract]
related_adrs: [ADR-0021]
openspec_change: openspec/changes/archive/2026-12-06-expose-order-submission-switch/
---

# S2-06 order submission switch in the order detail

## Objective

Let the web portal offer send and retry by the server switch `ERP_ORDER_WRITES`
(D64) instead of its own build variable, so turning submission on is one server
setting.

## Change made

The order detail gained a required boolean `submissionEnabled`. The read use case
derives it from the order delivery the application injects, which exists only with
`ERP_ORDER_WRITES=on`: the same condition submit, retry and approval test before
answering 503. The module reads no environment variable, the read makes no ERP
call and no extra query, and no other configuration value is sent. No ERP route,
filter or call changed, and submit, retry and approval are unchanged.

## Resulting behavior

- With `ERP_ORDER_WRITES=on`, every reader of an order (owner, MANAGER, FINANCE,
  a seller who sees a colleague's order) reads `submissionEnabled: true`.
- With `off`, or without the variable, every reader reads `false`, and submit and
  retry answer 503 as before.
- 401, 403 and 404 answers are unchanged, and none carries `submissionEnabled`.

## Impact

- API: additive field on `GET /api/v1/orders/{id}` only, the one route that uses
  the detail schema. The list and the bodies of create, replace, submit, retry and
  the finance queue are unchanged. `openapi.json` regenerated.
- Web: can replace `VITE_ORDER_SUBMISSION` with this field (separate change).
- ERP: no change; the ERP is shared by every team (D64).
- Security: one boolean that is not secret and the same for every signed-in
  reader; authorization is unchanged.
- Database, environment and dependencies: no change.
- ADR evaluation: not applicable. The change is an additive, reversible response
  field that states the switch of ADR-0021; it chooses no new boundary, dependency
  or cross-cutting rule.

## Validations executed

Node 22, pnpm 12.5.1, `VITEST_MAX_WORKERS=2`, 2026-12-06.

TDD evidence:

- Red: `pnpm exec vitest run` on `orders.service.test.ts`,
  `orders.router.test.ts` and `orders.openapi.test.ts` gave 12 failed, 309 passed.
- Green: the same run gave 321 passed.

Full gates:

- `pnpm format:check`: "All matched files use Prettier code style!"
- `pnpm verify` (typecheck, lint, tests, architecture, specs, OpenAPI, skills):
  exit 0; 68 test files and 1500 tests passed, architecture 3 tests passed,
  specs 21 passed and 0 failed.
- `pnpm test:coverage`: 68 files and 1500 tests passed; statements 92.84%,
  branches 89.97%, functions 91.36%, lines 94.18%.
- `pnpm build`: exit 0.
- Integration, only the two affected files (`orders-access.integration.test.ts`
  and `orders.integration.test.ts`, `VITEST_MAX_WORKERS=1`): 171 tests passed. The
  full `pnpm test:integration` runs in CI; the database does not change.
- `pnpm exec openspec validate expose-order-submission-switch --strict`: valid.
- `pnpm test:container`: not run, because delivery, migrations, health checks and
  Docker behavior did not change.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-06-expose-order-submission-switch/proposal.md)
- [Delta spec](../../openspec/changes/archive/2026-12-06-expose-order-submission-switch/specs/order-tracking/spec.md), merged into [the order-tracking spec](../../openspec/specs/order-tracking/spec.md)
- [Design](../../openspec/changes/archive/2026-12-06-expose-order-submission-switch/design.md)
- [Tasks](../../openspec/changes/archive/2026-12-06-expose-order-submission-switch/tasks.md)
- Archived by the session that reviewed the release from `develop` to `main`, on a decision Antonio delegated to it on 2026-12-06 ("decide, see if it makes sense").
- [ADR-0021](../adr/0021-erp-order-write-boundary.md)

## Usage

Read `submissionEnabled` from `GET /api/v1/orders/{id}` and offer send and retry
only when it and `isOwner` are `true` and the status allows it. Turn submission on
or off with `ERP_ORDER_WRITES` on the server; it takes effect at the next start.

## Implementation notes

- `submissionEnabled: true` is not a promise that a send succeeds: ownership,
  status, eligibility, credit, the retry wait and the ERP still decide.
- A page keeps the value of its last read; after a restart that turns the switch
  off, a submit answers 503 as before.
