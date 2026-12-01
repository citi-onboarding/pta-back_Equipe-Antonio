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

Prepare the separate DistriLux production database with the released schema, the first ERP synchronization and individual portal accounts, in that order.

## Change made

- The seed exits before connecting when the resolved environment is production.
- The provisioning CLI validates every account before connecting, preserves existing accounts and uses the application's password hashing function. A transaction-level lock serializes overlapping provisioning runs against the same database.
- The CLI trims the email and the seller code, and refuses the replacement character and control characters without normalizing Unicode. It checks each new seller code, by exact comparison, against the synchronized customers. It refuses to run when a test seed account already exists in the target database.
- `--allow-seller-without-customers` lets a seller exist before the seller has customers. It never replaces `--confirm-production`, and it still refuses when the `customers` table is empty.
- Errors are actionable and safe: a fixed message per problem with the physical line number, grouped up to 20 per run, and only a short code for a database error. No message carries an email, a name, a password, a cell value, the connection string or the database user.
- A private credential artifact is prepared before the transaction commits. The CLI publishes it at an unused path after commit and preserves it for manual reconciliation when the result is uncertain. A failed cleanup of the staged file no longer hides the original failure.
- The operations guide is rewritten as twelve numbered steps with a goal, commands, a check and a failure path for each. It runs the ERP synchronization before the accounts, chooses the connection variant for each step, takes a backup before each write, and includes a guarded restoration and a failure table. The final check signs in with one real seller through the application run on the operator's machine, without the ERP key and listening only on `127.0.0.1`, and the last step deletes every secret and personal file from the private directory.
- A failed removal of the staged credential file no longer hides the reason a provisioning run failed, in the error path as well as in the staging step.

## Resulting behavior

- Provisioning accepts a private account CSV and produces one 20-character password for each newly created account. An exact rerun creates zero accounts.
- A seller's account retains the exact ERP seller code used by the authorization checks, and the seller sees only the portfolio of that code.
- The operator takes a new backup before each migration, synchronization attempt and provisioning run.
- The rollout order is: migrations, test-account check, ERP synchronization, accounts, final check.

## Impact

The rollout uses the existing migration history, sign-in routes, authorization rules and ERP synchronization. It adds no migration, route or environment variable. The production project is recreated while it is empty in `us-east-1`, the region that ADR-0005 and the international transfer record specify. Existing TLS policy applies.

## Validations executed

- The rewritten guide ran from step 3 to step 11 on a local PostgreSQL 17.12 in Docker with TLS, a synthetic certificate authority and a synthetic ERP. The run applied 14 migrations, synchronized 3 customers, 2 products and 2 receivables, and created 4 accounts from the account file. A fifth account, for a seller without customers, was created in a second run with `--allow-seller-without-customers`. The count of test seed accounts stayed 0. A seller account received `403` for a customer of another seller. Restoring the archive taken before provisioning to a separate local database changed the account count from 5 to 0 and kept 14 migrations, 3 customers, 2 products and 2 receivables.
- After the independent review, the blocks that changed ran again, taken from the guide text, on a new local PostgreSQL 17.12 with TLS and the synthetic ERP: the migration state check (14 migrations not yet applied, no connection setting left behind), the comparison of 14 applied against 14 expected, the UTF-8 export of the seller codes (accents intact), the local sign-in of two sellers (`200` for an own customer and `403` for a customer of another seller, no session row left, the ERP key back in the session and the port closed) and the close-out (the private directory empty).
- Each refusal of the guard function and each failure forced during the rehearsal behaved as the failure table says. The rehearsal found one defect, in which a failed `pg_dump` left an empty archive in `secrets/`. The guide now removes it, and the scenario was repeated with no file left.
- `pnpm verify` passed with 454 unit and HTTP tests in 30 files, three architecture checks and eight strictly validated OpenSpec items.
- `pnpm test:coverage` passed with 96.26% statements, 94.13% branches, 95.78% functions and 97.37% lines.
- `pnpm test:integration` passed all 268 tests across 12 files. The provisioning file holds 56 cases, 37 of them new. The 19 original cases keep their assertions.
- `pnpm build` and `pnpm exec openspec validate production-database --strict` passed.
- `pnpm test:container` passed on commit `7bb5964`, the last commit before this record was updated, and no file that the image copies changed afterwards. It had also passed on the commit before the review fixes. The first runs on the final code were stopped by the operating system for lack of memory, so the run was repeated alone, with the browser closed.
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

The code uses the existing authentication, TLS and ERP contracts. This change introduces no system-wide architecture decision.

Two operational items remain open. Antonio runs the single real-key ERP rehearsal on an approved private target during an exclusive key window. The production rollout follows review, merge and release. Production connections, account counts, ERP completion and the DocuData decision need separate operational evidence. A dedicated PostgreSQL user for the API is a Sprint 3 item.

The isolated restore command was also rehearsed in separate Docker containers with conflicting PostgreSQL connection settings inherited by the operator shell.
