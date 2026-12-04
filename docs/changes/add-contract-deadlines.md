---
change_id: add-contract-deadlines
date: 2026-12-01
status: in-progress
owners: [Bruno Rodrigues]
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
- The seed creates 6 fictional `DEMO-` contracts for customers `C0001` to `C0006` with dates relative to the seed day; a contract whose customer is missing is skipped with a warning naming the customer code.
- `pnpm import:contracts` loads the real contracts from `analysis/data/contracts.json` (git-ignored) or from a path given as the first argument, all or nothing.
- Decision D-ENDS-ON ([ADR-0013](../adr/0013-contract-situation-computed-on-read-and-ends-on-is-last-day.md)): `ends_on` is the last day of validity; the contract is still in force on that day and is `expired` only from the next day.

## Resulting behavior

- The manager receives `asOf` (today in Recife) and the contracts with `number`, `customer { code, companyName }`, `endsOn`, `noticeDeadline`, `situation` and `hasAmendment`, ordered by ascending notice deadline (past deadlines first), then by number.
- The deadline is `endsOn` minus the notice days. With an amendment, `endsOn` already holds the most recent amendment's end date. Auto-renewal and the amendment flag do not change the calculation.
- The situation is `expired` when today is after `endsOn`; otherwise `notice_overdue` when the deadline is before today; otherwise `notify_by` when the deadline is within the warning window; otherwise `on_track`.
- A contract whose end date is today is still in force (`notice_overdue`, or `notify_by` when the notice is 0); one that ended yesterday is `expired`.
- A seller, a finance user and an admin receive 403; a request without a session receives 401. No 403 body carries a contract number or a company name.
- A database failure, or a result that does not match the response schema, answers a generic 500 problem with no company name or contract number in the body or the log.
- The response never carries a CNPJ, payment terms or the minimum volume.
- The seed creates the demo contracts and the users, skips contracts of missing customers with one warning each, exits 0 and leaves existing contracts unchanged on a second run.
- The import command validates the whole file first and writes nothing on any problem (invalid row, duplicate number, unknown customer, missing file, invalid JSON); its output has counts and field paths only, never a value from the file.

## Impact

- API: a new route and new schemas in `openapi.json` (additive; no existing consumer breaks). The contracts screen (S2-16) will consume it.
- Database: one additive migration, `20261201135727_add_contracts`. The foreign key to `customers` required adding `contracts` to the two `TRUNCATE` statements of the sales-dashboard repository integration test. The unmerged S2-02 also edits `schema.prisma`, `create-app.ts`, `create-api-contract.ts`, `openapi.json` and the generated client, so the PR merged second must rebase and regenerate the client.
- Security: only MANAGER reads contracts, checked on the server. No personal data. Real contract data is never in Git: `analysis/data/` is ignored, the seed and the tests are fictional, and the import prints no value from the file.
- Environment: the optional variable `CONTRACT_NOTICE_WARNING_DAYS`, documented in `.env.example`. No new secret.
- Observability: no new logging; bodies, company names and contract numbers are never logged.
- The list is ordered by ascending deadline, so long-expired contracts come first. This is our reading of "ordered by the nearest deadline" and is not confirmed yet by the product owner; changing it is a one-line sort change that does not alter the payload.

## Validations executed

Run on branch `feat/s2-15-contratos` (base `origin/develop`, `474b52c`), Node 22.23.5, `npx -y pnpm@12.5.1`:

- `pnpm db:generate`: `Generated Prisma Client (7.10.1) to ./src/shared/database/generated`.
- `pnpm format:check`: `All matched files use Prettier code style!`
- `pnpm verify`: exit 0. Unit tests `Test Files 36 passed (36)`, `Tests 515 passed (515)`; architecture `Tests 3 passed (3)`; `openspec validate --all --strict --no-interactive` `Totals: 8 passed, 0 failed (8 items)` including `change/add-contract-deadlines`; `openapi:check` and `skills:check` passed.
- `pnpm test:coverage`: `Tests 515 passed (515)`; `All files` 96.54% statements, 94.4% branches, 96.21% functions, 97.55% lines.
- `pnpm build`: exit 0.
- `pnpm test:integration`: `Test Files 15 passed (15)`, `Tests 240 passed (240)`.
- `pnpm test:container`: `Production container smoke test passed.` with migration `20261201135727_add_contracts` applied. The first attempt failed because the development API container held port 3001; it was stopped for the run and restarted afterwards.
- `git check-ignore -v analysis/data/contracts.json`: `.gitignore:17:analysis/data/`.
- Search of the branch diff and the commit messages for `CF-NNNN-NNN` and formatted CNPJ patterns: no match.

## Related artifacts

- Proposal: `openspec/changes/archive/2026-12-01-add-contract-deadlines/proposal.md`
- Specification: `openspec/changes/archive/2026-12-01-add-contract-deadlines/specs/contract-deadlines/spec.md`
- Design: `openspec/changes/archive/2026-12-01-add-contract-deadlines/design.md`
- Tasks: `openspec/changes/archive/2026-12-01-add-contract-deadlines/tasks.md`
- ADR: [ADR-0013](../adr/0013-contract-situation-computed-on-read-and-ends-on-is-last-day.md)

## Usage

- Read the list: `GET /api/v1/contracts` with a manager session.
- Demo data: run `pnpm sync:erp` and then `pnpm db:seed`. The seed needs the ERP customers `C0001` to `C0006`. Every run rewrites the six `DEMO-` contracts with dates relative to that day; contracts with other numbers are never changed.
- Real contracts: prepare `analysis/data/contracts.json` locally (a JSON array of objects with `number`, `customerCode`, `startsOn`, `endsOn`, `noticeDays`, `autoRenewal`, `paymentTermsDays`, `minimumMonthlyCents`, `hasAmendment`; `paymentTermsDays` is the longest term the contract states) and run `pnpm import:contracts` or `pnpm import:contracts <path>`.
- Warning window: set `CONTRACT_NOTICE_WARNING_DAYS` (1 to 365, default 30).

## Implementation notes

- The seed dates are relative to the day of the latest run: every run rewrites all terms of `DEMO-001` to `DEMO-006`.
- The writer of a row stores the effective end date after an amendment; the code never reads amendment documents.
- The import script computes no dates; a contract whose end date is not written in the document is settled by whoever prepares the file.
