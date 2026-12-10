## Why

The sign-in response carries the session token, and the private routes carry customer and credit data. Neither forbids caching, so a browser or an intermediate cache may keep a copy (finding S3-34-A2).

## What Changes

- Every response under `/api/v1` carries `Cache-Control: no-store`, including refusals and errors.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `user-authentication`: adds the requirement that API responses are not cached.

## Impact

- **Business:** a token or customer data is not left behind in a cache.
- **Code:** a new middleware in `src/shared/http/`, mounted once in `createApp`.
- **API:** one response header. `openapi.json` is unchanged, and web and mobile need no change.
- **Database:** no migration.
- **Security:** closes S3-34-A2.
- **Observability:** no change.
- **Documentation:** change summary and an ADR.

## Out of scope

- S3-34-A1 and S3-34-A3.
- Routes outside `/api/v1` (health, OpenAPI document and its page).
