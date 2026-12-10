---
change_id: forbid-api-response-caching
date: 2026-12-09
status: in-progress
owners: [Bruno Rodrigues]
tags: [security, http]
related_adrs: [ADR-0035]
openspec_change: openspec/changes/archive/2026-12-09-forbid-api-response-caching/
---

# S3-34-A2 forbid caching of API responses

## Objective

Keep browsers and intermediate caches from storing the session token and customer data.

## Change made

A middleware in `src/shared/http/no-store.ts`, mounted once on `/api/v1` before any other handler.

## Resulting behavior

- Every response under `/api/v1` carries `Cache-Control: no-store`, including `400`, `401`, `429` and `500`.
- Routes outside `/api/v1`, such as the liveness check, are unchanged.

## Impact

One response header. No change to `openapi.json`, the database or the environment, and web and mobile need no change.

## Validations executed

| Command                                                    | Result                                                                     |
| ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| `pnpm format:check`                                        | `All matched files use Prettier code style!`                               |
| `pnpm verify` (includes `pnpm typecheck`)                  | exit 0, `Tests 1998 passed (1998)`, OpenSpec `Totals: 30 passed, 0 failed` |
| `pnpm test:coverage`                                       | exit 0, 92.97% lines                                                       |
| `pnpm build`                                               | exit 0                                                                     |
| `DOTENV_CONFIG_PATH=tests/no-dotenv pnpm test:integration` | `Test Files 46 passed (46)`, `Tests 1089 passed \| 3 expected fail (1092)` |
| `openspec validate forbid-api-response-caching --strict`   | `Change 'forbid-api-response-caching' is valid`                            |

Before the change, 4 tests of `src/app/no-store.test.ts` and 4 of the authentication integration file failed with `expected undefined to be 'no-store'`. Mounting the middleware on the whole application made the liveness test fail.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-09-forbid-api-response-caching/proposal.md)
- [Specification delta](../../openspec/changes/archive/2026-12-09-forbid-api-response-caching/specs/user-authentication/spec.md)
- [Design](../../openspec/changes/archive/2026-12-09-forbid-api-response-caching/design.md)
- [Tasks](../../openspec/changes/archive/2026-12-09-forbid-api-response-caching/tasks.md)
- [ADR-0035](../adr/0035-forbid-caching-of-api-responses.md)

## Usage

Not applicable: the header is set for every request.

## Implementation notes

The fix goes after the tests of `prove-session-lifecycle`. No separate planning prompt or Gate 1 was run for it: the owner chose to plan the fix in the working session.
