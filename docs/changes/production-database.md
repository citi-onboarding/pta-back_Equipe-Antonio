---
change_id: production-database
date: 2026-12-01
status: in-progress
owners: [AntonioNetoG]
tags: [deployment, database, security, erp-sync]
related_adrs: [ADR-0005, ADR-0011]
openspec_change: openspec/changes/production-database/
---

# S2-01 Production database setup

## Objective

Prepare the separate DistriLux production database with the released schema, individual portal accounts and an initial ERP synchronization.

## Change made

- The seed exits before connecting when the resolved environment is production.
- The provisioning CLI validates every account before connecting, preserves existing accounts and uses the application's password hashing function. A transaction-level lock serializes overlapping provisioning runs against the same database.
- A private credential artifact is prepared before the transaction commits. The CLI publishes it at an unused path after commit and preserves it for manual reconciliation when the result is uncertain.
- The operations guide requires target verification, a successful backup before each write and an isolated restore rehearsal.

## Resulting behavior

- Provisioning accepts a private account CSV and produces one 20-character password for each newly created account. An exact rerun creates zero accounts.
- A seller's account retains the exact ERP seller code used by the authorization checks.
- The operator takes a new backup before each migration, provisioning run and synchronization attempt.

## Impact

The rollout uses the existing migration history, sign-in routes, authorization rules and ERP synchronization. The production guide uses the currently selected project in `us-west-2` and records its difference from ADR-0005 for Antonio to confirm before rollout. Existing TLS policy applies.

## Validations executed

- The clean Docker PostgreSQL 17.12 rehearsal applied 14 migrations and provisioned two synthetic accounts. Restoring the pre-sync public-schema archive to a separate local database recovered the same 14 migration records and two users. The synthetic ERP round reported completed and stored one customer, one product, one receivable, zero seller changes and one completed run.
- The PowerShell guard passed nine checks with mocked command boundaries. It rejected missing confirmation, a mismatched target, incorrect or repeated TLS options, a failed dump and an unreadable archive. It allowed each selected write after a fresh successful backup and archive check.
- `pnpm verify` passed with 454 unit and HTTP tests, three additional architecture checks and eight strictly validated OpenSpec items.
- `pnpm test:coverage` passed with 96.26% statements, 94.13% branches, 95.78% functions and 97.37% lines.
- `pnpm build` passed.
- `pnpm exec openspec validate production-database --strict` passed.
- `pnpm test:integration` passed all 231 tests across 12 files.
- The final provisioning integration file passed all 19 cases. These cover sign-in, seller isolation, output faults before and after commit, and rejection of a URL whose query options redirect the database host.
- `pnpm test:container` passed on retry. The first run failed during the initial PostgreSQL connection.
- The Prisma seed refused production execution even with database settings absent.
- The Node driver and libpq negotiated TLS with the approved synthetic CA. The Node driver rejected the server without the CA. Prisma Migrate reached the migration status check with its strict CA settings against the TLS-only local server and failed without the CA.

## Related artifacts

- [Operations guide](../operations/production-database.md)
- [Proposal](../../openspec/changes/production-database/proposal.md)
- [Design](../../openspec/changes/production-database/design.md)
- [Tasks](../../openspec/changes/production-database/tasks.md)
- [Seed specification](../../openspec/changes/production-database/specs/test-user-provisioning/spec.md)
- [Account provisioning specification](../../openspec/changes/production-database/specs/production-user-provisioning/spec.md)
- [Production operations specification](../../openspec/changes/production-database/specs/production-database-operations/spec.md)
- [ADR-0005](../adr/0005-hosting-on-railway-and-supabase.md)
- [ADR-0011](../adr/0011-database-server-verification.md)

## Usage

Use the operations guide from the released commit. Prepare the CSV inside the ignored `secrets/` directory and deliver generated credentials through the approved private channel.

## Implementation notes

The code uses the existing authentication, TLS and ERP contracts. The current project region is a rollout decision to confirm with Antonio. This change introduces no system-wide architecture decision.

Antonio runs the real-key rehearsal on an approved private target during an exclusive key window. The production rollout follows review, merge and release. Production connections, account counts, ERP completion and the DocuData decision need separate operational evidence.

The isolated restore command was also rehearsed in separate Docker containers with conflicting PostgreSQL connection settings inherited by the operator shell.
