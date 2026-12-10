## Why

The administrator (IT) needs to see who can enter the portal and with which role. The API has no route for it today, so the web `/usuarios` screen shows only its title (S3-20).

## What Changes

- Add `GET /api/v1/users`, for ADMIN only, returning every portal account as `{ users: [{ id, email, role, sellerCode }] }`, ordered by e-mail.
- Publish the route in `openapi.json`.

In scope: the read route, its contract and its tests.

Out of scope: creating, editing, deactivating or deleting users; password reset (accounts keep coming from `pnpm users:provision`); pagination, search, filters or sort parameters; names, last sign-in or session data; any change to authentication or the database schema; the web screen.

## Capabilities

### New Capabilities

- `user-directory`: lets an administrator read the list of portal accounts with e-mail, role and seller code.

### Modified Capabilities

None.

## Impact

- Business: the administrator can audit who has access and with which role.
- API: one new read route; no existing route changes. The web screen depends on it, so the API is deployed before or together with the web.
- Security: e-mails are personal data. Access requires a live session with the ADMIN role; password hashes and session data never leave the server.
- Database migration: none.
- Observability: the listed accounts are never logged.
- Documentation: `openapi.json` and `docs/changes/add-user-list.md`. No ADR.
