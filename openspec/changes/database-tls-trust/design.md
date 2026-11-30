## Context

The database has "Enforce SSL" on. The `pg` driver (through `@prisma/adapter-pg`) treats `sslmode=require` as full verification, and the Supabase root is not in the Node.js trust store. Railway builds the image from the Dockerfile (ADR-0005).

## Goals / Non-Goals

**Goals:** verified TLS between the API and the database, with trust limited to that connection and no application code.

**Non-Goals:** certificate rotation automation and changes to how migrations are run from an operator machine.

## Decisions

- **Certificate in the repository (`certs/supabase-root-2021.crt`), copied to `/app/certs`.** It is public. Alternative: a variable holding the PEM text, which needs application code and a new setting.
- **Trust through `sslrootcert` in `DATABASE_URL`.** Alternative: `NODE_EXTRA_CA_CERTS`, which would extend the Supabase root to every outbound connection of the process.
- **No unverified mode.** `uselibpqcompat=true&sslmode=require` encrypts without checking the server identity and was rejected.

## Risks / Trade-offs

- [The provider rotates its root before 2031] → readiness fails at deploy time; replace the file with the one from the database settings page.
- [The delivery test fails after April 2031] → intended: the file must be replaced.
- [The same image used with another database] → the file is unused unless `DATABASE_URL` points to it.

## Migration Plan

Merge into `develop`, release to `main`, then set `DATABASE_URL` on Railway with `?sslmode=verify-full&sslrootcert=/app/certs/supabase-root-2021.crt`. Rollback: redeploy the previous image.
