---
change_id: guard-contract-dates
date: 2026-12-04
status: in-progress
owners: [Alam Menezes, Kaio Ruan]
tags: [contracts, notice-deadline, seed, production-operations]
related_adrs: [ADR-0013]
openspec_change: openspec/changes/archive/2026-12-04-guard-contract-dates/
---

# S2-15 review: representable contract dates, ERP-based demo seed and a guarded production import

## Objective

Close the PR #25 review findings on the contracts change (S2-15):

- a stored or imported contract could carry a notice deadline outside the API's date range and break the manager list;
- the seed added fictional customers to the ERP mirror and froze the demo dates;
- the real import could write to production without confirmation.

## Change made

- Migration `20261202190000_guard_contract_deadlines` (additive) adds the check `contracts_notice_deadline_range_check`: `ends_on` between 0001-01-01 and 9999-12-31, and `notice_days` no greater than the days from 0001-01-01 to `ends_on`. Comparing day counts avoids overflowing PostgreSQL date arithmetic.
- The import validates the same invariant. It also rejects a start date before 0001-01-01, because PostgreSQL has no year 0. Failures carry only the field path.
- `prisma/seed-contracts.ts` exports `seedDemoContracts(transaction, today)`, which `prisma/seed.ts` runs in a transaction with a 30-second timeout (D24, D26):
  - it checks the ERP customers C0001 to C0006 before any write;
  - it upserts `DEMO-001` to `DEMO-006` by number with every term built for the day;
  - it never creates a customer.
- `import:contracts` parses one optional file path and `--confirm-production` in any order (D25); the default file is `secrets/contracts.json`, the path of the production guide (D50). It targets production when `NODE_ENV=production` or when the host of `DATABASE_URL` is not `localhost`, `127.0.0.1` or `[::1]`, as `history:load` does; without the confirmation it stops before reading anything. A failed customer read and a failed write share one generic message.
- `docs/operations/production-database.md` (D50):
  - a `contracts` step with the fixed path `secrets/contracts.json`;
  - a numbered step 8, "Import the contracts", right after the ERP synchronization (the foreign key needs the customers), with Run, Check and If it fails; the later steps are renumbered;
  - the final check (step 10) counts the contracts and expects no `DEMO-` contract;
  - the close-out deletes `secrets/contracts.json`.

## Resulting behavior

- A contract whose deadline falls outside 0001-01-01..9999-12-31 is rejected by the database and by the import, without affecting other rows. A deadline of exactly 0001-01-01 is accepted.
- An import row starting on 0000-06-01 is rejected as `0.startsOn`. One starting on 0001-01-01 is accepted.
- `pnpm db:seed` with the six ERP customers writes six demo contracts linked to them and adds no customer. A second run on the same day changes nothing. A run on a later day rewrites the demo terms to that day. A contract with another number is never touched.
- `pnpm db:seed` with one of those customers missing exits 1 with `Demo contracts need ERP customers C0001 to C0006; N are missing. Run pnpm sync:erp before pnpm db:seed.` It writes no contract; the test accounts created before the check remain.
- `pnpm import:contracts <file>` with `NODE_ENV=production`, or against a remote database such as staging, exits 1 with `Production requires --confirm-production.` and writes nothing. `--confirm-production` before or after the file imports it; alone, it imports `secrets/contracts.json`. Against a local database outside production no confirmation is needed. An unknown or repeated option, or a second path, prints `Usage: pnpm import:contracts [<file>] [--confirm-production]` and exits 2.
- A database failure while reading the customers or writing the contracts prints `Contract import failed: the database could not be read or written. Nothing was written.`

## Impact

- API: none. Route, schemas, authorization and `openapi.json` are unchanged by this change.
- Database: one additive constraint. Any existing row that violates it blocks the migration and must be corrected first, without logging its contents. Rollback is a forward migration that drops the constraint.
- Operations:
  - `pnpm sync:erp` must run before `pnpm db:seed`;
  - homologation always has the four situations on the day of the latest seed;
  - a production import goes through the guarded guide step, which takes a backup first;
  - the import must not run again once F20 writes contracts through the screen, because it overwrites rows with the same number.
- Security and privacy:
  - the seed no longer adds fictional rows to the ERP customer mirror, which feeds search and triage;
  - no output carries a value from the contract file or an error detail;
  - contracts hold company data; a sole proprietor is covered by the [international transfer record](../privacy/international-data-transfer.md) (D51).
- Pending (D27, Antonio with the product owner):
  - the list order;
  - an auto-renewal contract past its end date shown as expired;
  - no warning when the notice period exceeds the contract's duration.
- Pending (Antonio): a database seeded from the unmerged `ced1c06` build may hold `DEMO-CUSTOMER-*` rows. `SELECT count(*) FROM customers WHERE erp_code LIKE 'DEMO-CUSTOMER-%'` shows them. This change does not delete them.

## Validations executed

Run on branch `feat/s2-15-contratos` at `37b87ef`, the final code of the review corrections, after the merge of `develop` `d35f31f` (#27), with Node 24.12.0 and pnpm 12.5.1, on 2026-12-04. The gates ran one at a time. The commit that records them changes only this file and passed `pnpm format:check` again.

- `pnpm format:check`: `All matched files use Prettier code style!`
- `pnpm verify` exited 0:
  - typecheck and lint;
  - `Test Files 60 passed (60)`, `Tests 1196 passed (1196)`;
  - architecture `Tests 3 passed (3)`;
  - `openspec validate --all --strict`: `Totals: 16 passed, 0 failed (16 items)`;
  - `openapi:check` and `skills:check`.
- `pnpm test:coverage`: `Tests 1196 passed (1196)`. All files: 93.82% statements, 91.4% branches, 91.84% functions, 94.84% lines.
- `pnpm build`: exit 0.
- `pnpm test:integration`: `Test Files 27 passed (27)`, `Tests 532 passed (532)`.
- `pnpm test:container`: `All migrations have been successfully applied.` and `Production container smoke test passed.`
- `analysis/test-history-backup-guard.ps1` (reads the guard function of the production guide): `History backup guard refusal tests passed.`

TDD evidence of the last corrections: at `26c5711`, before the fix `1b4ecca`, `src/app/run-import-contracts-command.test.ts` gave `Tests 6 failed | 15 passed (21)` (a remote host read the file without the flag, the default was still `analysis/data/contracts.json`, invalid arguments exited 1). After the fix it gives `21 passed (21)`, and `src/app/import-contracts-command.integration.test.ts` gives `19 passed (19)`.

Earlier runs, before the merge of `d35f31f`, are kept in the pull request history (`a6c3901`, `adbd79d`).

## Related artifacts

- Proposal: `openspec/changes/archive/2026-12-04-guard-contract-dates/proposal.md`
- Specification: `openspec/changes/archive/2026-12-04-guard-contract-dates/specs/contract-deadlines/spec.md`
- Design: `openspec/changes/archive/2026-12-04-guard-contract-dates/design.md`
- Tasks: `openspec/changes/archive/2026-12-04-guard-contract-dates/tasks.md`
- ADR: [ADR-0013](../adr/0013-contract-situation-computed-on-read-and-ends-on-is-last-day.md), unchanged. No new ADR: the decisions are local to the contracts seed and import and follow the existing production guard of `scripts/provision-users.ts`.
- Base change: [add-contract-deadlines](add-contract-deadlines.md).

## Usage

- Demo data: `pnpm sync:erp`, then `pnpm db:seed`.
- Local import: `pnpm import:contracts` reads `secrets/contracts.json`, or `pnpm import:contracts <path>`.
- Staging import: the database host is remote, so the command asks for `--confirm-production` there too: `pnpm import:contracts <path> --confirm-production`, after a backup.
- Production import: `Invoke-ProductionDatabaseStep contracts '--confirm-production'` ([guide](../operations/production-database.md)).

## Implementation notes

- The seed's upsert is keyed by the six fixed `DEMO-` numbers, so no other contract can be reached.
- The production guard lives in `runImportContractsCommand`, which receives the arguments, `NODE_ENV` and `DATABASE_URL`, so the check is unit-tested and also runs when the script is called directly.
