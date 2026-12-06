## Why

A contract row accepted by the database can have a notice deadline outside the API's civil-date range, which makes the whole manager list fail. The import also accepts dates outside that range.

The PR review (S2-15, decisions D24, D25 and D26) found three more problems:

- the seed created fictional customers in the ERP mirror table;
- the demo contract dates froze on the first seed day;
- the real contract import could write to production without the confirmation the other production writers require.

## What Changes

- Reject contract terms whose calculated notice deadline cannot be represented as a four-digit civil date, in the database and at import. The import also rejects a start date before 0001-01-01. Regression tests cover the invalid and valid boundary dates. The existing calculation and response are preserved.
- The demo contract seed links the six `DEMO-` contracts to the ERP customers C0001 to C0006 and creates no customer. When any of those customers is missing it fails with a fixed message and writes no contract (D24).
- Every seed run rewrites the six `DEMO-` contracts with that day's terms, so the four situations stay visible during homologation. Contracts with other numbers are never touched (D26).
- With `NODE_ENV=production`, or against a database host that is not local, the real contract import requires `--confirm-production` and otherwise exits without reading or writing. The file path and the flag are accepted in any order (D25); invalid arguments exit 2 and the default file is `secrets/contracts.json` (D50). A database read failure gets the same generic message as a write failure.
- The production database guide gains a `contracts` step with a fixed path and a check that no `DEMO-` contract exists in production (D50).
- Out of scope: editing contracts (F20), alerts (F22), list order and auto-renewal display (D27, pending with the product owner).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `contract-deadlines`:
  - stored and imported terms must yield a representable notice deadline;
  - the demo seed requires the ERP customers and refreshes the demo dates;
  - the real import is guarded in production.

## Impact

- API: none. No route, schema or authorization change.
- Database: an additive check constraint (`20261202190000_guard_contract_deadlines`). Any existing invalid row must be corrected before the migration. No other migration.
- Security and operations:
  - production writes of real contracts need an explicit confirmation, run through the guarded guide step, which takes a backup first;
  - the seed no longer adds fictional rows to the ERP customer mirror;
  - outputs keep carrying no value from the contract file.
- Operations: `pnpm sync:erp` must run before `pnpm db:seed`. The import must not run again once F20 writes contracts through the screen, because the import rewrites rows with the same number.
- Documentation: README, change summaries, production database guide and the international transfer record (D51).
