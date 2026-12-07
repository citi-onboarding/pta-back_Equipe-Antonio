---
change_id: add-churn-risk-list
date: 2026-12-07
status: in-progress
owners: [back]
tags: [churn, authorization, migration, api]
related_adrs: [ADR-0024]
openspec_change: openspec/changes/archive/2026-12-07-add-churn-risk-list/
---

# S3-01 churn risk list stored and served by role

## Objective

Let the manager see every customer at risk of stopping buying, and each seller
the ones in their own portfolio, and record that a contact was made (US-027,
US-028, US-016).

## Change made

- Migration `20261207000000_add_churn_risk` creates `churn_scores` and
  `churn_contacts` (`CREATE TABLE` only, no foreign keys or secondary indexes).
- New `churn-risk` module with `GET /api/v1/churn-risk` and
  `POST /api/v1/churn-risk/{customerCode}/contact`.
- `pnpm churn:import [<file>] [--confirm-production]` loads the model CSV,
  replacing the previous scores in one transaction under an exclusive table
  lock.
- The billed-receivables union and the exact-integer conversion moved from the
  sales dashboard to `src/shared/database/`. Its tests pass unchanged.
- `import:contracts` now exports its argument parser and production check, which
  `churn:import` reuses.

## Resulting behavior

- A manager reads every active customer at high or medium risk; a seller only
  the own portfolio; `FINANCE` and `ADMIN` get `403`, no session gets `401`.
- With no imported score, risk follows days since the last issued title (60 to 89
  high, 30 to 59 medium; 90 or more is a lost customer, out of the list and the
  counts); with any score, the imported band and reason.
- Filters `seller`, `segment` and `band`; counts ignore `band`.
- A seller marks a contact on an own customer, a manager on any; another
  portfolio and an unknown code get the same `404`.
- A file with any invalid row or unknown customer writes nothing and prints no
  value from the file.

## Impact

- API: two additive routes. For S3-05 and S3-08: items carry `segment` (also a
  filter), a manager may post the contact, `lastPurchaseOn` may be `null`, and a
  seller sending another `seller` gets an empty list, not the `400` of
  `GET /api/v1/orders`.
- Database: additive migration; the previous version runs against the new
  schema. Rollback is redeploying it, the tables can stay.
- Privacy: new row in `docs/privacy/international-data-transfer.md` (which
  employee contacted a customer, and when).
- Not done: no production import, no scheduling of the model or its import.
- Risks: see ADR-0024 (pending history, reversal titles, stale model scores).

## Validations executed

Run on 2026-12-07 with Node 22.23.5 and pnpm 12.5.1, base `develop` `3fc2ac4`.

| Command                                      | Result                                       |
| -------------------------------------------- | -------------------------------------------- |
| `pnpm format:check`                          | `All matched files use Prettier code style!` |
| `pnpm verify` (typecheck, lint, unit, specs) | 75 files, 1682 tests passed; 22 specs passed |
| `pnpm test:coverage`                         | 75 files, 1682 tests; lines 94.75%           |
| `pnpm test:integration`                      | 36 files, 890 tests passed                   |
| `pnpm build`                                 | exit 0                                       |
| Container smoke test (see below)             | `Production container smoke test passed.`    |
| `prisma migrate diff` on a disposable DB     | `No difference detected.`                    |
| `git check-ignore -v` on the score CSV       | ignored by `.gitignore:18:analysis/data/`    |

`pnpm test:container` could not bind port 3001, held by a local development
container. The smoke test ran from a temporary copy of
`scripts/test-container.mjs` that differs only in the host port (3002).

Two tests were shown to fail without their protection: without `LOCK TABLE` the
concurrent import left both sets of scores, and a storage error that repeats the
database message was caught in the log.

The table predates the 90-day cut, added in review on the same day. After it,
`pnpm format:check`, `pnpm verify` (1682 tests), `pnpm test:coverage` and
`pnpm build` passed again; the integration suite ran in CI.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-07-add-churn-risk-list/proposal.md)
- [Specification](../../openspec/changes/archive/2026-12-07-add-churn-risk-list/specs/churn-risk-list/spec.md)
- [Design](../../openspec/changes/archive/2026-12-07-add-churn-risk-list/design.md)
- [Tasks](../../openspec/changes/archive/2026-12-07-add-churn-risk-list/tasks.md)
- [ADR-0024](../adr/0024-provisional-churn-risk-by-days-until-model-scores.md)

## Usage

```bash
pnpm churn:import                    # analysis/data/churn/churn-scores.csv
pnpm churn:import path/to/file.csv --confirm-production
```

## Implementation notes

Importing a model file is a team decision (ADR-0024). To return to the days
rule, delete the rows of `churn_scores`.
