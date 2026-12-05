---
change_id: fix-server-response-validation
date: 2026-12-03
status: done
owners: [Kaio Ruan da Silva Barros]
tags: [authentication, erp-sync, response-validation]
related_adrs: []
openspec_change: openspec/changes/archive/2026-12-04-fix-server-response-validation/
---

# S2-20 server response validation

## Objective

Classify malformed server-generated authentication and ERP synchronization responses as server faults with safe logs, instead of client validation errors.

## Change made

The login, current-user, synchronization trigger, synchronization status, and run-history routes now use the existing `sendValidated` response boundary. Its body parameter is tied to the schema output type. Existing agent-run and document-triage calls use localized type assertions where their reader contracts remain broader; runtime validation is unchanged.

## Resulting behavior

- Malformed login or current-user output returns generic 500 Problem Details and logs a fixed error without token, email, password, or schema issues.
- Malformed synchronization trigger, status, or history output returns the same generic 500 and fixed safe error log.
- A `/me` request without a session user, which only happens if the route is mounted without `authenticate`, now returns a generic 500 instead of 400 and logs the fixed error "The current user is missing."
- Invalid login input and invalid run-history paging still return 400 without invoking the service or reading runs.
- Valid responses and existing authorization remain unchanged.

## Impact

The API changes only the error classification for invalid server output. The generated OpenAPI contract is unchanged because valid response shapes do not change. No database migration, environment variable, dependency, or rollout step is required. The existing request logger provides route and request ID context; the error itself contains no body or cause.

## Validations executed

- Focused Red: `vitest run src/modules/auth/auth.router.test.ts src/modules/erp-sync/erp-sync.router.test.ts` failed five assertions with actual 400 versus expected 500; invalid-input cases passed. `tsc --noEmit` reported the expected unused `@ts-expect-error` while the helper body was `unknown`.
- Focused Green and Refactor: 3 files, 13 tests passed; `tsc --noEmit` passed.
- Format: `prettier --check .` passed after local dependency cleanup.
- Lint: `eslint .` passed.
- Final `pnpm verify` on `origin/develop` `7e14015`: typecheck and lint passed; 54 unit files and 1,015 tests passed; 3 architecture tests passed; strict OpenSpec validated 15 items; OpenAPI and skills checks passed.
- Architecture: `vitest run tests/architecture` passed, 3 tests.
- Final `pnpm test:coverage` passed 1,015 tests with 93.68% statement coverage. An earlier run on the prior base had a timing failure in an existing PostgreSQL connection timeout test while build ran concurrently; an isolated rerun passed.
- Strict OpenSpec: `openspec validate --all --strict --no-interactive` passed, 15 items on the final base.
- OpenAPI: `node --import tsx scripts/check-openapi.ts` passed.
- Skills: `node scripts/check-agent-skills.mjs` passed after syncing the ignored mirror.
- Final `pnpm format:check` and `pnpm build` passed after typecheck.
- Integration: initial attempts in the sandbox could not reach Docker. With Docker access, 7 command-spawn tests initially failed because the system Corepack shim pointed to a missing pnpm module under Node 26; a temporary PATH shim to pnpm 12 made them pass 7/7. Final `pnpm test:integration` on `origin/develop` `7e14015` passed all 23 suites and 420 tests.
- `pnpm install --offline` initially could not resolve packages from the isolated sandbox cache. Outside the sandbox, pnpm 12 validated the lockfile and installed dependencies. Tests used Node 22.23.2.

## Review corrections (Antonio's session, 05/12)

- Merged `develop` at `8223132` (S2-15 contracts and S2-04 order submission). The only conflict was the index in this folder. `typecheck` proves the new `sendValidated` callers in contracts and orders.
- The route tests now give the request the real logger with an in-memory stream and search the written JSON line (without hostname, pid and time) for credentials and schema field names. Before, `JSON.stringify` of the mocked call turned the error into `{}` and the checks could never fail. Two local mutations of `send-validated.ts`, the `ZodError` as `cause` and its message appended to the thrown error, each failed all five route tests on the text search; both were reverted.
- Agent runs narrow only `purpose` and step `kind` instead of casting the whole list and detail bodies. Removing `total` from the list body now fails `typecheck`; with the old casts it compiled. The triage cast stays, with a comment, because the stored result is read back as `unknown`.
- The shared log helper lives in `tests/support/captured-log.ts`. The Docker build stage now copies `tests/support`, as it already copies `tests/integration`, because `pnpm build` typechecks the test files under `src/`; without it `pnpm test:container` failed to build the image.
- A new test covers `/me` without a session user: generic 500 and the fixed message "The current user is missing."
- The `sendValidated` type test uses `expectTypeOf`; typing the body back to `unknown` fails `typecheck`. The JSDoc says why the body follows the schema output.
- The change is archived with Antonio's confirmation (decision D74). Listing the 500 in `openapi.json` and in the ERP synchronization runbook, and the same `.parse` defect in the triage service, stay outside this PR.
- Gates on the corrected head are recorded in the pull request description.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-04-fix-server-response-validation/proposal.md)
- [Authentication delta](../../openspec/changes/archive/2026-12-04-fix-server-response-validation/specs/user-authentication/spec.md)
- [ERP synchronization delta](../../openspec/changes/archive/2026-12-04-fix-server-response-validation/specs/erp-sync/spec.md)
- [Design](../../openspec/changes/archive/2026-12-04-fix-server-response-validation/design.md)
- [Tasks](../../openspec/changes/archive/2026-12-04-fix-server-response-validation/tasks.md)
- ADR: Not applicable. This reuses an established response and logging pattern and makes no new durable architecture, dependency, or security-policy decision.

## Usage

Not applicable; the existing routes behave the same for valid requests.

## Implementation notes

The change is archived. Docker and pnpm 12 are required for integration.
