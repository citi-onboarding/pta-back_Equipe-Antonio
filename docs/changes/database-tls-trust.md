---
change_id: database-tls-trust
date: 2026-11-30
status: in-progress
owners: [AntonioNetoG]
tags: [security, deployment, database, tls]
related_adrs: [ADR-0010]
openspec_change: openspec/changes/database-tls-trust/
---

# Verified TLS between the API and the database

## Objective

Let the delivered API connect to a Supabase database that requires SSL, and
verify that it is talking to that database, so the first deploy on Railway can
happen.

## Change made

- `certs/supabase-root-2021.crt` holds the public Supabase root certificate,
  valid until 2031-04-26. It contains no private key.
- The `runtime` stage of the Dockerfile copies `certs/` to `/app/certs`, owned
  by `root` and readable by the `node` user that runs the API.
- Delivery tests check that the committed certificate is a currently valid,
  self-signed Supabase certificate authority without a private key, and that
  the runtime stage copies it.
- The README documents the `DATABASE_URL` form that verifies the database, and
  ADR-0010 records the decision.

No application code and no environment variable changed.

## Resulting behavior

- With `sslmode=verify-full&sslrootcert=/app/certs/supabase-root-2021.crt` in
  `DATABASE_URL`, the API checks the server certificate chain and host name.
- A server whose certificate does not chain to that root is refused, and
  `/health/ready` does not report ready.
- A `DATABASE_URL` without those parameters behaves as before.

## Impact

- **API:** no change to routes, schemas, or `openapi.json`.
- **Security:** the connection to the database is encrypted and the server is
  verified. The extra trust applies to that connection only, not to the ERP or
  other outbound calls.
- **Operations:** unblocks the first API deploy. `DATABASE_URL` on Railway
  carries the two parameters.
- **Database:** no migration.

## Validations executed

Run on 2026-11-30, on branch `chore/s1-deploy-database-tls`, rebased on `develop` at `5a00dfc`:

- `pnpm format:check`: passed.
- `pnpm verify`: passed. Typecheck, lint, 454 unit and HTTP tests, 3
  architecture tests, `openspec validate --all --strict` (7 of 7), the OpenAPI
  check, and the skills check.
- `pnpm test:coverage`: passed, with 96.26% of statements, 94.13% of branches,
  95.78% of functions, and 97.37% of lines.
- `pnpm build`: passed.
- `pnpm test:container`: passed.
- `openspec validate database-tls-trust --strict`: passed.
- TLS handshake from inside the built image to the Supabase session pooler,
  without credentials: verified with `/app/certs/supabase-root-2021.crt`
  (TLS 1.3, host name checked) and refused with the Node.js default trust store
  (`SELF_SIGNED_CERT_IN_CHAIN`).
- `pg-connection-string`, as installed for `@prisma/adapter-pg` (`pg` 8.23.1),
  loads the file named by `sslrootcert` and keeps the default server
  verification.
- Signing in to the database through the image: not run. It needs the database
  password and happens at the first Railway deploy, through `/health/ready`.
- `pnpm test:integration`: not applicable, because no database behavior changed.

## Related artifacts

- [Proposal](../../openspec/changes/database-tls-trust/proposal.md)
- [Design](../../openspec/changes/database-tls-trust/design.md)
- [Spec delta: backend-foundation](../../openspec/changes/database-tls-trust/specs/backend-foundation/spec.md)
- [Tasks](../../openspec/changes/database-tls-trust/tasks.md)
- [ADR-0010: The API verifies the database server with the provider root certificate in the image](../adr/0010-database-server-verification.md)
- [ADR-0005: Hosting on Railway and Supabase](../adr/0005-hosting-on-railway-and-supabase.md)

## Usage

Set `DATABASE_URL` on the host to
`postgresql://<user>:<password>@<host>:5432/postgres?sslmode=verify-full&sslrootcert=/app/certs/supabase-root-2021.crt`.

## Implementation notes

- The certificate expires on 2031-04-26, and the delivery test fails from then
  on. Replace it with the file from the database settings page.
- A production Supabase project must be checked against the same root before it
  is used.
- How `prisma migrate`, run from an operator machine, verifies the server is out
  of scope and was not checked.
