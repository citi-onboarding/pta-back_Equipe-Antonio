## Why

S1-01 establishes server-side sign-in and authorization for the DistriLux portal and mobile app. It enables the client sign-in flow and the protected features in S1-04, S1-06, S1-07, and S1-09.

## What Changes

- Add sign-in, sign-out, and current-user operations under `/api/v1/auth`.
- Persist users, their assigned roles, password hashes, and revocable sessions. Expire sessions after eight hours of inactivity by default.
- Enforce role restrictions on the server and return a uniform response for invalid credentials.
- Publish the validated HTTP contract and document the session strategy in ADR-0001.
- Scope excludes user management, account registration, password resets, client implementation, and seed data.

## Capabilities

### New Capabilities

- `user-authentication`: Establish and revoke user sessions, retrieve the current identity, and enforce route access by role.

### Modified Capabilities

- `backend-foundation`: Keep URL query strings out of structured request logs.

## Impact

- **API** — Three new operations and a bearer security scheme in generated OpenAPI. Kaio and Alam confirmed the response format without changes.
- **Database** — Additive PostgreSQL migration for `users`, `sessions`, and the user role enum.
- **Security** — The server checks credentials and route access. Sessions expire after idle time or sign-out.
- **Observability** — Keep credentials, session tokens, and user data out of request logs.
- **Documentation** — Add the session ADR and record verification in the change summary.
