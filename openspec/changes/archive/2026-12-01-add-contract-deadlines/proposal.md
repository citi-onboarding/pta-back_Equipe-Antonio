## Why

DistriLux has already missed renewal notice deadlines because contract dates are scattered across documents. Managers need one list of supply contracts where the server computes the notice deadline and the situation of each contract (US-021, RN-11). Task S2-15, Sprint 2; it unblocks S2-16 (screen), F20 (AI-proposed contract) and F22 (notices).

## What Changes

- New `contracts` table (new migration that only creates): number (unique), customer, start, end, notice days, auto-renewal, payment terms, minimum monthly volume in cents, amendment flag, creation time.
- New read route `GET /api/v1/contracts`, MANAGER only, returning every contract with its notice deadline and one of four situations, ordered by the nearest deadline.
- The deadline and the situation are computed on every request from the stored dates and the Recife calendar (ADR-0008); they are never stored.
- New environment variable `CONTRACT_NOTICE_WARNING_DAYS` (default 30) for the "notify by" window.
- Seed: 6 fictional `DEMO-` contracts with dates relative to the seed day.
- Operator script `import:contracts` that loads the 6 real contracts from a git-ignored local JSON file, all-or-nothing, printing counts and field paths only.
- Non-goals: creating/editing contracts (F20), notices (F22), the screen (S2-16), pagination/filters, returning payment terms or minimum volume, a "renewed" state, reading PDFs.

## Capabilities

### New Capabilities

- `contract-deadlines`: stored supply contracts, notice deadline and four-state situation computed on read, manager-only list ordered by deadline, demo seed and local import.

### Modified Capabilities

## Impact

- API: new path in `openapi.json` (additive; no existing consumer breaks).
- Database: one additive migration (table, unique index, FK to `customers.erp_code`, three CHECK constraints). The new FK requires `contracts` in two `TRUNCATE` statements of an existing integration test.
- Security: MANAGER only, enforced on the server; no personal data; no real contract data in Git, logs, errors or the PR; database messages never reach clients or output.
- Observability: no new logging of bodies, names or numbers.
- Docs: change doc, ADR-0013 (including decision D-ENDS-ON).
- Shared code: `addDays` exported from `business-date.ts`; `env.ts` gains one variable.
