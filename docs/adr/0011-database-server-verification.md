---
title: ADR-0011
status: accepted
date: 2026-11-30
owners: [AntonioNetoG]
tags: [security, deployment, database, tls]
supersedes: null
superseded_by: null
---

# 0011: The API verifies the database server with the provider root certificate in the image

## Context

The Supabase database has "Enforce SSL" on, and its server certificate chains to
the Supabase root authority, which is not in the Node.js trust store. The API
runs on Railway (ADR-0005), outside the provider network, and the connection
carries credentials and customer data. The `pg` driver, used through
`@prisma/adapter-pg`, verifies the server only when it can build the chain to a
trusted root.

## Decision

- **Verified connections only.** The deployed API connects with
  `sslmode=verify-full`, which checks both the certificate chain and the host
  name. Unverified modes are not used.
- **Certificate in the repository.** The public Supabase root certificate is
  committed under `certs/` and copied into the production image at `/app/certs`.
  It holds no private key.
- **Trust limited to the database connection.** `DATABASE_URL` names the
  certificate in `sslrootcert`. The process-wide trust store is not extended.
- **No new setting.** Application code and environment validation are unchanged.

## Consequences

### Positive

- The API refuses a server that cannot prove it is the database.
- The Supabase root is not trusted for the ERP or any other outbound call.
- The image still works with another database: the file is unused unless
  `DATABASE_URL` points to it.

### Negative

- The image carries a provider-specific file.
- The certificate expires in April 2031, or earlier if the provider rotates its
  root. Replacing it needs a new image and a release.
- With `sslrootcert`, only this root is trusted for the database connection, so
  a move to another provider changes `DATABASE_URL` and possibly the image.

## Alternatives considered

### Encrypt without verifying the server

`uselibpqcompat=true&sslmode=require` encrypts the traffic but accepts any
server. It leaves the connection open to interception.

### `NODE_EXTRA_CA_CERTS`

It would extend the Supabase root to every TLS connection of the process.

### Certificate text in an environment variable

It needs application code, a new setting, and its validation, for a value that
is public.

## References

- [ADR-0005: Hosting on Railway and Supabase](0005-hosting-on-railway-and-supabase.md)
- [OpenSpec change](../../openspec/changes/database-tls-trust/proposal.md)
- [Change summary](../changes/database-tls-trust.md)
