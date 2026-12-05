---
change_id: add-contract-deadlines
date: 2026-12-01
status: in-progress
owners: [Bruno Rodrigues, Kaio Ruan]
tags: [contracts, notice-deadline, authorization, seed]
related_adrs: [ADR-0013]
openspec_change: openspec/changes/archive/2026-12-01-add-contract-deadlines/
---

# Contracts and notice deadline on the server (S2-15)

## Objective

DistriLux lost renewal notice deadlines because contract dates were scattered. This change stores supply contracts and lets the manager read, from the server, each contract's notice deadline and situation, ordered by the nearest deadline (RN-11, US-021).

## Change made

- A new `contracts` table (new migration that only creates): unique `number`, `customer_code` (foreign key to `customers.erp_code`), `starts_on`, `ends_on`, `notice_days`, `auto_renewal`, `payment_terms_days`, `minimum_monthly_cents`, `has_amendment` and `created_at`, with three `CHECK` constraints (`ends_on >= starts_on`, non-negative notice days, non-negative payment terms and minimum volume). No calculated column.
- A new `contracts` module with a pure function that computes the notice deadline and the situation, a service that lists contracts for the Recife day of an injected clock, a repository that rethrows database failures as a generic error, and a read-only route `GET /api/v1/contracts` for the MANAGER role.
- `CONTRACT_NOTICE_WARNING_DAYS` (default 30, 1 to 365) sets the "notify by" window. `addDays` is now exported from `business-date.ts`.
- The seed writes 6 fictional `DEMO-` contracts for the ERP customers `C0001` to `C0006` with dates relative to the seed day. It creates no customer and writes no contract when any of them is missing ([guard-contract-dates](guard-contract-dates.md)).
- `pnpm import:contracts` loads the real contracts from `secrets/contracts.json` (git-ignored, the path of the production guide) or from a given path, all or nothing. In production, or against a database host that is not local, it requires `--confirm-production`; invalid arguments print the usage and exit 2.
- Decision D-ENDS-ON ([ADR-0013](../adr/0013-contract-situation-computed-on-read-and-ends-on-is-last-day.md)): `ends_on` is the last day of validity; the contract is still in force on that day and is `expired` only from the next day.

## Resulting behavior

- The manager receives `asOf` (today in Recife) and the contracts with `number`, `customer { code, companyName }`, `endsOn`, `noticeDeadline`, `situation` and `hasAmendment`, ordered by ascending notice deadline (past deadlines first), then by number.
- The deadline is `endsOn` minus the notice days. With an amendment, `endsOn` already holds the most recent amendment's end date. Auto-renewal and the amendment flag do not change the calculation.
- The situation is `expired` when today is after `endsOn`; otherwise `notice_overdue` when the deadline is before today; otherwise `notify_by` when the deadline is within the warning window; otherwise `on_track`.
- A contract whose end date is today is still in force (`notice_overdue`, or `notify_by` when the notice is 0); one that ended yesterday is `expired`.
- A seller, a finance user and an admin receive 403; a request without a session receives 401. No 403 body carries a contract number or a company name.
- A database failure, or a result that does not match the response schema, answers a generic 500 problem with no company name or contract number in the body or the log.
- The response never carries a CNPJ, payment terms or the minimum volume.
- The seed creates the users and then the demo contracts. When one of C0001 to C0006 is missing it exits 1 with no contract (the users remain). Every run rewrites the six demo contracts with that day's terms and never changes another contract.
- The import command validates the whole file first and writes nothing on any problem (invalid row, duplicate number, unknown customer, missing file, invalid JSON); its output has counts and field paths only, never a value from the file.

## Impact

- API: a new route and new schemas in `openapi.json` (additive; no existing consumer breaks). The contracts screen (S2-16) will consume it.
- Database: one additive migration, `20261201135727_add_contracts`. The foreign key to `customers` required adding `contracts` to the two `TRUNCATE` statements of the sales-dashboard repository integration test. A second additive migration, `20261202190000_guard_contract_deadlines`, keeps every notice deadline representable ([guard-contract-dates](guard-contract-dates.md)).
- Security: only MANAGER reads contracts, checked on the server. The contracts hold company data; a sole proprietor whose company name carries a person's name is covered by the [international transfer record](../privacy/international-data-transfer.md). Real contract data is never in Git: `secrets/` is ignored, the seed and the tests are fictional, and the import prints no value from the file.
- Environment: the optional variable `CONTRACT_NOTICE_WARNING_DAYS`, documented in `.env.example`. No new secret.
- Observability: no new logging; bodies, company names and contract numbers are never logged.
- The list is ordered by ascending deadline, so long-expired contracts come first. This is our reading of "ordered by the nearest deadline" and is not confirmed yet by the product owner; changing it is a one-line sort change that does not alter the payload.

## Validations executed

The gates of this change, including the review corrections and the merge of `develop`, are recorded in [guard-contract-dates](guard-contract-dates.md#validations-executed). Checks specific to this change:

- `git check-ignore -v secrets/contracts.json`: `.gitignore:2:secrets/`.
- The seed sources are checked by T20 (`src/app/seed-contracts.test.ts`) for a `CF-` number, a formatted CNPJ and 14 digits in a row.

## Related artifacts

- Proposal: `openspec/changes/archive/2026-12-01-add-contract-deadlines/proposal.md`
- Specification: `openspec/changes/archive/2026-12-01-add-contract-deadlines/specs/contract-deadlines/spec.md`
- Design: `openspec/changes/archive/2026-12-01-add-contract-deadlines/design.md`
- Tasks: `openspec/changes/archive/2026-12-01-add-contract-deadlines/tasks.md`
- ADR: [ADR-0013](../adr/0013-contract-situation-computed-on-read-and-ends-on-is-last-day.md)

## Usage

- Read the list: `GET /api/v1/contracts` with a manager session.
- Demo data: run `pnpm sync:erp` and then `pnpm db:seed`. The seed needs the ERP customers `C0001` to `C0006`. Every run rewrites the six `DEMO-` contracts with dates relative to that day; contracts with other numbers are never changed.
- Real contracts: prepare `secrets/contracts.json` locally (a JSON array of objects with `number`, `customerCode`, `startsOn`, `endsOn`, `noticeDays`, `autoRenewal`, `paymentTermsDays`, `minimumMonthlyCents`, `hasAmendment`; `paymentTermsDays` is the longest term the contract states) and run `pnpm import:contracts` or `pnpm import:contracts <path>`. The command asks for `--confirm-production` when `NODE_ENV=production` or when the host of `DATABASE_URL` is not `localhost`, `127.0.0.1` or `[::1]`, so an import into staging needs it too. In production, use the `contracts` step of the [production database guide](../operations/production-database.md), which adds `--confirm-production` and takes a backup first.
- Warning window: set `CONTRACT_NOTICE_WARNING_DAYS` (1 to 365, default 30).

## Implementation notes

- The seed dates are relative to the day of the latest run: every run rewrites all terms of `DEMO-001` to `DEMO-006`.
- The writer of a row stores the effective end date after an amendment; the code never reads amendment documents.
- The import script computes no dates; a contract whose end date is not written in the document is settled by whoever prepares the file.
- The import must not run again once F20 writes contracts through the screen: it upserts by number and would overwrite those edits.
- Open with the product owner (D27): the list order puts long-expired contracts first, an auto-renewal contract past its end date shows "expired", and the import does not warn when the notice period exceeds the contract's duration.
