## Why

The Supabase database now rejects connections without SSL, and its certificate is signed by the Supabase root authority, which Node.js does not trust by default. The API cannot be deployed to Railway until the delivered image can verify that it is talking to the database.

## What Changes

- Add the public Supabase root certificate to the repository, under `certs/`.
- Copy `certs/` into the production image.
- Document the `DATABASE_URL` form that verifies the database: `sslmode=verify-full` with `sslrootcert` pointing at the certificate inside the image.

In scope: the certificate file, the image, delivery tests, and the deployment documentation.

Non-goals: application code, a new environment variable, trusting the Supabase root for other outbound connections (ERP, AI model), local development databases, and the Railway project itself.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `backend-foundation`: the delivered image carries what it needs to verify the database server.

## Impact

- API and database migrations: none.
- Security: the API-to-database connection is encrypted and the server identity is verified. The extra trust is limited to the database connection. The committed file is a public certificate and holds no private key.
- Business: unblocks the first API deployment, and therefore the portal sign-in.
- Observability: none.
- Documentation: README, an ADR, and `docs/changes/database-tls-trust.md`.
- Operations: the certificate expires in April 2031. A delivery test fails once it is expired.
