## Context

Production accounts and ERP data require a separate Supabase database. The existing seed is intended for test users. The current implementation uses Prisma, the shared password helper and the existing ERP synchronization command.

## Goals / Non-Goals

**Goals:** Validate every input before writes, protect credential delivery, preserve existing users, and provide a repeatable backup and recovery guide.

**Non-Goals:** New migrations, API routes, history loading, deployment of the API, scheduled synchronization and user-management screens.

## Decisions

- Reuse the shared password helper, Prisma roles, database adapter and existing ERP synchronization. Normalize emails as the login does and preserve seller codes exactly.
- Stage a private credential artifact before committing database changes. Use exclusive creation and ensure uncertain commit outcomes retain recovery material. Coordinate concurrent invocations so delivered credentials correspond to inserted rows.
- Require production confirmation for provisioning. The operational guide uses an explicit guarded procedure for existing migration and sync commands, with a verified backup before each write.
- Use verified TLS and the session pooler as described by ADR-0005 and ADR-0011. The existing production project is in us-west-2 by the user's instruction, while the ADR specifies us-east-1. Record this deviation for Antonio.

## Risks / Trade-offs

- A database transaction cannot atomically commit a filesystem artifact. Recovery must distinguish confirmed rollback from uncertain commit and preserve private recovery material until reconciliation.
- File mode bits alone do not establish a private Windows ACL. Verify access restrictions before writes, fail closed if they cannot be established, and test this on Windows as well as using synthetic fault injection.
- ERP lease and cooldown state are database-local. Antonio coordinates a shared-key exclusive window across environments.
- Production data and backups require private operator handling. Actual rollout and restoration are separately verified after release.
