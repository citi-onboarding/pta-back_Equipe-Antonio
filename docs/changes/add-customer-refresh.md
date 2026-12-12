---
change_id: add-customer-refresh
date: 2026-12-07
status: in-progress
owners: [Bruno Rodrigues]
tags: [customers, erp, credit]
related_adrs: [ADR-0029]
openspec_change: openspec/changes/add-customer-refresh/
---

# S3-13 refresh one customer from the ERP on demand

## Objective

Let a seller, manager or finance user bring one customer's registration and titles up to date before closing an order, without waiting for the synchronization, which runs every 30 minutes (US-003), and without letting clicks exhaust the ERP quota (RN-15).

## Change made

- `POST /api/v1/customers/{code}/refresh`, composed in `src/app/create-customer-refresh.ts` from the ERP client, the customers module and the synchronization writers.
- Additive migration `20261209000000_add_customer_refreshes`: the per-customer window and the time of the last successful refresh.
- `dataAsOf` in the customer record.
- The record read, the credit calculation and the synchronization writers are reused unchanged.

## Resulting behavior

- A refresh reads the customer and every complete page of titles within the shared 15-second deadline, stores them and answers the recalculated record with `refreshedAt` (updated by S3-38-A1; ADR-0039).
- A second refresh of the same customer within 120 seconds answers `429` with `retryAfter` and `Retry-After`, on any instance.
- A seller gets `404` outside the current portfolio; `ADMIN` gets `403`.
- With the ERP not configured or failing, a cooldown, a round holding the turn or a lost turn, the answer is `503` with the stored record, and no customer or title is written. Without an ERP read, the window is not spent.
- An ERP `429` with `Retry-After` on a refresh records that wait as the synchronization cooldown (at most 5 minutes): no refresh calls the ERP until it ends, and a round triggered meanwhile answers `cooling_down`.
- If the ERP moved the customer to another seller, the change is recorded and the former seller receives the record without credit figures.
- The record tells the time of its data (`dataAsOf`): the later of the last completed synchronization and the last successful refresh, or `null`.
- A synchronization triggered during a refresh answers `409 already_running`.
- The atomic write has a 10-second budget that includes the wait for a database connection (S3-50): statement limits come from the time left once the connection is obtained, and a timer abandons the write at the deadline even when no single statement reaches its own limit. Either way the write rolls back as a generic 500 and the previous record, titles and data time are kept.

## Impact

- **API:** one new route and two problem types (`customer-refresh-too-soon`, `customer-refresh-unavailable`); `dataAsOf` is additive. The portal button is a separate change in the web repository; the request can take more than 15 seconds.
- **Database:** one new table. Deploy applies the migration; rollback is reverting the code and keeping the table.
- **Environment:** no new variable; it uses `ERP_API_URL` and `ERP_API_KEY`, independent of `ERP_ORDER_WRITES`.
- **Risks:** see ADR-0029: a skipped round during a refresh or within a wait a refresh recorded, and no limit across customers (RN-15). Antonio accepted them on 2026-12-09 (review decisions D1, D2 and D6).

## Validations executed

Node 24.12.0, pnpm 12.5.1, on 2026-12-09, on `26a2993` (after the review fixes and the merge of `develop`).

| Command                 | Result                                                                                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`     | `All matched files use Prettier code style!`                                                                                                                     |
| `pnpm verify`           | typecheck and lint clean; `Test Files 98 passed`, `Tests 1999 passed (1999)`; architecture `3 passed`; `openspec validate --all --strict`: `30 passed, 0 failed` |
| `pnpm test:coverage`    | `Tests 1999 passed (1999)`; lines 92.89% overall                                                                                                                 |
| `pnpm build`            | exit 0                                                                                                                                                           |
| `pnpm test:integration` | `Test Files 46 passed (46)`, `Tests 1132 passed (1132)`                                                                                                          |
| `pnpm test:container`   | `All migrations have been successfully applied.` (25 migrations), `Production container smoke test passed.`                                                      |

`pnpm openapi:check` and `pnpm typecheck` run inside `pnpm verify`.

Addendum, 2026-12-11 (S3-50, branch `fix/s3-40-write-deadline-after-connect`), Node 24, pnpm 12.5.1:

| Command                 | Result                                                           |
| ----------------------- | ---------------------------------------------------------------- |
| `pnpm format:check`     | `All matched files use Prettier code style!`                     |
| `pnpm verify`           | clean; `openspec validate --all --strict`: `44 passed, 0 failed` |
| `pnpm test:coverage`    | `Test Files 105 passed (105)`, `Tests 2125 passed`               |
| `pnpm build`            | exit 0                                                           |
| `pnpm test:integration` | `Test Files 54 passed (54)`, `Tests 1646 passed`                 |

`pnpm test:container` was not run: no migration, health check or Docker behavior changed.

Review correction on the same branch (S3-50): the write is also abandoned by a timer at the deadline, which adds the test `stops between statements at the deadline when the connection came late (S3-50)` and widens the margin of the single-statement test. Rerun after it: `pnpm typecheck`, `pnpm lint`, `pnpm test` (2125 passed), `pnpm test:architecture`, `pnpm spec:validate` (44 passed), `pnpm openapi:check`, `pnpm skills:check`, `pnpm format:check`, `pnpm build`, and the integration files of `src/modules/erp-sync` and `customer-refresh` (118 passed, against PostgreSQL 17). The full `pnpm test:integration` and `pnpm test:coverage` run in CI.

## Related artifacts

- [Proposal](../../openspec/changes/add-customer-refresh/proposal.md), [design](../../openspec/changes/add-customer-refresh/design.md), [tasks](../../openspec/changes/add-customer-refresh/tasks.md)
- Specification deltas: [customer-lookup](../../openspec/changes/add-customer-refresh/specs/customer-lookup/spec.md), [erp-sync](../../openspec/changes/add-customer-refresh/specs/erp-sync/spec.md)
- [ADR-0029](../adr/0029-manual-customer-refresh-shares-the-synchronization-turn.md)

## Usage

`POST /api/v1/customers/{code}/refresh` with a session, no body. On `429`, wait `retryAfter` seconds. On `503`, show `record` with its `dataAsOf`.

## Implementation notes

- `preserve-former-seller-history` is implemented but not archived, and modifies three of the same `customer-lookup` requirements. The deltas here are based on its text: it must be archived before this change, or its archive would drop `dataAsOf`.
- Open pull requests that change `create-app.ts`, the Prisma schema, the generated client or `openapi.json` will conflict; regenerate the last two after merging.
- The abandoned write can still have one statement in flight when the deadline passes; that statement is cut by its own limit (the time left when the connection was obtained) and the rollback waits for it.
- The write deadline check runs a statement-cancel tolerance of 50 ms (`DEADLINE_CANCEL_TOLERANCE_MS`): a storage error in the last 50 ms of the budget is reported as the deadline. Both end as the same generic 500.
