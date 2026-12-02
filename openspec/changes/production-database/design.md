## Context

Production accounts and ERP data require a separate Supabase database. The existing seed is intended for test users. The current implementation uses Prisma, the shared password helper and the existing ERP synchronization command.

## Goals / Non-Goals

**Goals:** Validate every input before writes, protect credential delivery, preserve existing users, and provide a repeatable backup and recovery guide.

**Non-Goals:** New migrations, API routes, history loading, deployment of the API, scheduled synchronization and user-management screens.

## Decisions

- Reuse the shared password helper, Prisma roles, database adapter and existing ERP synchronization. Normalize emails as the login does and preserve seller codes exactly.
- Stage a private credential artifact before committing database changes. Use exclusive creation and ensure uncertain commit outcomes retain recovery material. Coordinate concurrent invocations so delivered credentials correspond to inserted rows.
- Require production confirmation for provisioning. The operational guide uses an explicit guarded procedure for existing migration and sync commands, with a verified backup before each write.
- Use verified TLS and the session pooler as described by ADR-0005 and ADR-0011.
- **D1, region.** The production project is recreated in `us-east-1`, as ADR-0005 specifies, while it is empty. Rejected: keeping `us-west-2`. It adds about 60 to 70 ms to every query between the API in Virginia and the database in Oregon, lowers the work done in each 270 s synchronization round, forces corrections to ADR-0005, ADR-0010 and the transfer record, and moving later needs a dump of real personal data, a downtime window and a new rehearsal.
- **D2, order.** Migrations, then the seed-account check, then the ERP synchronization and only then the accounts. The command can check a seller code only when the customers are already stored. Rejected: accounts first, as the task listed them, because a typing error in a seller code would stay invisible and the seller would see an empty portfolio.
- **D3, seller without customers.** The command refuses a new SELLER whose code is not a stored customer's seller, and the explicit option `--allow-seller-without-customers` allows the exception. Rejected: never checking, which hides typing errors, and always refusing, which blocks a new seller or a former seller kept for history (ADR-0004). When no customer is stored the command refuses even with the option, which catches the wrong order.
- **Seller code text.** Surrounding whitespace is removed and nothing else changes. Rejected: Unicode normalization, because the synchronization stores the seller exactly as the ERP sends it, and the check compares exactly.
- **Errors.** Messages come from fixed templates with a line number and a column name, never a cell value, and record problems are reported together so the operator fixes the file in one pass.
- **Connection variant.** The guarded operation chooses the migration tool's or the application's connection setting by step and restores the previous one in a `finally` block, which removes the manual switch where operator error was most likely.
- **Restoration.** A `restore` step uses the same guarded operation, an explicit second confirmation and a dump from the private directory.

## Risks / Trade-offs

- A database transaction cannot atomically commit a filesystem artifact. Recovery must distinguish confirmed rollback from uncertain commit and preserve private recovery material until reconciliation.
- File mode bits alone do not establish a private Windows ACL. Verify access restrictions before writes, fail closed if they cannot be established, and test this on Windows as well as using synthetic fault injection.
- ERP lease and cooldown state are database-local. Antonio coordinates a shared-key exclusive window across environments.
- Production data and backups require private operator handling. Actual rollout and restoration are separately verified after release.
