## ADDED Requirements

### Requirement: Verifiable database identity in the delivered image

The production image SHALL include the public root certificate of the database provider, so that a `DATABASE_URL` with `sslmode=verify-full` and `sslrootcert` can verify the database server. The committed certificate MUST be a currently valid certificate authority and MUST NOT contain a private key.

#### Scenario: Committed certificate is usable

- **WHEN** the certificate under `certs/` is inspected
- **THEN** it is a self-signed certificate authority of Supabase whose validity period includes the current date, and the file holds no private key

#### Scenario: Image carries the certificate

- **WHEN** the production image is built from the Dockerfile
- **THEN** the runtime stage contains the certificate under `/app/certs`
