---
change_id: purge-expired-triage-files
date: 2026-12-08
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [triage, privacy, retention]
related_adrs: [ADR-0030]
openspec_change: openspec/changes/purge-expired-triage-files/
---

# S3-15 · Purge expired triage PDF files

## Objective

Enforce the recorded 90-day PDF deadline while preserving triage history and
AI execution costs.

## Change made

The repository purges due documents in transactions of at most 100 rows,
using the existing deadline index and conditional updates. It empties
`content` and changes both stored filename copies to `apagado`. A scheduler
route shares ERP synchronization's constant-time secret comparator, and a
local command invokes the same repository operation. List, detail and file
reads distinguish a purged document from an expired document still awaiting
purge. OpenAPI is generated from the route schemas.
The operation also clears expired `order_import_lines.printed_text` introduced
by S3-03 and, through S3-04's `purgeExpiredEvidence`, the PDF excerpts of
pending and discarded contract proposals whose source PDF expired (ADR-0027),
before clearing PDF bytes; the returned count remains PDF-only. Excerpts of a
proposal confirmed before its PDF expired follow the contract's retention.

## Resulting behavior

- The secret-only POST returns the count of PDFs newly purged. Missing or
  incorrect secrets return 401 without database mutation.
- A document with a future deadline retains its bytes; a due document is
  purged. Repeating a purge counts no already purged documents.
- Authorized readers retain the purged triage in list and detail, with its
  result and steps. File download returns 410 Problem Details with the
  prescribed Portuguese message.
- Completion logs include count and UTC timestamp without filename or content.
- An order draft requested from a purged PDF answers the same 410 and releases
  its import reservation before any AI reading. Each purge batch transaction
  may wait 10 s to start and run for 60 s, and a failed purge logs
  `TRIAGE_PURGE_FAILED` with its UTC timestamp only (review follow-up,
  2026-12-09).

## Impact

The API adds `POST /api/v1/document-triage/purge-expired` and 410 on the file
and order-draft routes. The authorized list and detail include purged terminal records; this
changes the earlier expiry contract. There is no schema migration, new secret,
or dependency. Antonio configures the daily scheduler after deployment.
Rollback disables the scheduler and deploys the prior application; already
purged bytes cannot be restored by application rollback. Historic backups
follow provider retention.

## Validations executed

- `pnpm install --frozen-lockfile`: completed with pnpm 12.5.1 and Node
  22.23.2 after the sandbox DNS restriction was bypassed; lockfile preserved.
- `pnpm lint` and `pnpm typecheck` passed after integration with S3-03. The
  full unit rerun with two workers passed 1,800/1,800 tests. An initial
  default-concurrency run timed out on two unrelated temporary-file tests;
  both passed on the rerun.
- `pnpm test:architecture`: 3/3; `pnpm spec:validate`: 25/25;
  `pnpm openapi:check` and `pnpm skills:check` passed.
- `pnpm format:check`: all matched files use Prettier style.
- `pnpm test:coverage` with default concurrency timed out on one unrelated
  temporary-file history test. The full rerun with two workers passed
  1,800/1,800 tests with 93.84% line coverage.
- `pnpm test:integration`: 36 files and 905 tests passed against migrated
  PostgreSQL via Docker before the late-completion fix. After that fix, the
  two affected files passed 28/28 PostgreSQL tests, including the new late
  completion and overlapping purge scenarios. The full integrated rerun after
  S3-03 passed 38 files and 981/981 tests against PostgreSQL via Docker.
- `pnpm build`: TypeScript typecheck and build exited 0 after S3-03 integration.
- `openspec validate purge-expired-triage-files --strict --no-interactive`:
  change valid.

## Related artifacts

- [Proposal](../../openspec/changes/purge-expired-triage-files/proposal.md)
- [Document retention spec](../../openspec/changes/purge-expired-triage-files/specs/document-retention/spec.md)
- [Document triage delta](../../openspec/changes/purge-expired-triage-files/specs/document-triage/spec.md)
- [Design](../../openspec/changes/purge-expired-triage-files/design.md)
- [Tasks](../../openspec/changes/purge-expired-triage-files/tasks.md)
- [ADR-0030](../adr/0030-retain-triage-history-after-pdf-purge.md)

## Usage

Configure the daily scheduler or run `pnpm triage:purge` locally as described
in [operations](../erp-sync-operations.md#daily-triage-pdf-purge).

## Implementation notes

The existing AI execution table has no foreign key to the triage document,
so its cost remains when bytes are cleared. Its user foreign key restricts
user deletion; deactivation is a separate workflow.
