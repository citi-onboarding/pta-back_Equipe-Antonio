## Context

The database accepts any nonnegative integer for notice days. PostgreSQL dates extend beyond the four-digit API representation, while JavaScript date arithmetic can overflow. The demo seed and the real contract import are operator commands that write the `contracts` table. See proposal.md.

## Goals / Non-Goals

**Goals:**

- Keep all stored deadlines representable and reject invalid imports before writes.
- Keep the demo data consistent with the ERP mirror and current on every seed day.
- Make a production import an explicit, confirmed act.

**Non-Goals:**

- Change business notice rules.
- Expose new API fields.
- Clean up rows written by earlier branch builds.

## Decisions

- **Database range check.** Add a new database check for the representable range and validate the same invariant during import. Avoid an arbitrary notice-day cap in storage; limit the result instead. Keep the existing stricter import limit. Existing migrations remain untouched.
- **Demo seed (D24, D26).** The contract part of the seed is a function that receives the transaction and the Recife day, so integration tests can run it for fixed days.
  - It first counts the ERP customers C0001 to C0006 and throws the fixed message before any contract write.
  - It then upserts each `DEMO-` number with every term from the builder.
  - The upsert is keyed by the six fixed numbers, so no other contract can be reached.
  - Rejected: creating dedicated demo customers, because it pollutes the ERP mirror used by search and triage. Also rejected: `createMany` with `skipDuplicates`, which freezes the dates.
  - The seed transaction gets a 30-second timeout, so a slow remote database does not abort it.
- **Import guard (D25).** The command parses its arguments: one optional positional file and `--confirm-production`, in any order. It receives `NODE_ENV` and `DATABASE_URL` instead of reading the process, so the guard is unit-tested. Production is `NODE_ENV=production` or a database host other than `localhost`, `127.0.0.1` and `[::1]`, as in `scripts/load-history.ts`, so a remote staging database also asks for the flag. The guard runs before the file or the database is read. Invalid arguments print the usage and exit 2. The default file is `secrets/contracts.json`, the fixed path of the production guide (D50), so real data has one place. Rejected: checking only in the guide, because the script could still run directly.
- **Guide step (D50).** The `contracts` step uses a fixed path in `secrets/`, so the guard function's backup and target checks always run first.

## Risks / Trade-offs

- [Existing invalid rows prevent the migration] → Identify and correct them before deployment without logging their contents. PostgreSQL date subtraction must avoid integer overflow and is verified with integration tests.
- [Seeding stops when the ERP sync has not run] → The README orders `pnpm sync:erp` before `pnpm db:seed`, and the message says so.
- [The import overwrites a row edited through F20] → It is documented: the import must not run again once F20 writes contracts.

## Migration Plan

1. Preflight existing data.
2. Apply the additive constraint.
3. Deploy.

Roll back with a forward migration that removes the constraint if needed. The seed and import changes need no migration.
