# S1-13 TDD evidence

Gate 1 passed on 2026-11-28 (independent review, round 2; see `tasks/S1-13/portao-1-revisao.md` outside the repository). Each phase was explained in Portuguese and run only after the task owner confirmed it. Node 22.23.2.

## T21 — shared client reports its own retry (design decision 4)

Command: `pnpm exec vitest run src/shared/erp/erp-client.test.ts -t "reports its own retry"`

Red: two parameterized cases were added to `src/shared/erp/erp-client.test.ts`.

- A 429 with `Retry-After: 1` is followed by a valid page.
- A 503 without Retry-After is followed by a valid page.

In both cases the list query passes `onRetry`, and the injected `wait` records each event. The page assertion passed because the client already retries once. Both cases then failed on the event assertion and not on import or setup:

- `expected [ 'wait' ] to deeply equal [ 'onRetry:rate_limited', 'wait' ]`;
- `expected [ 'wait' ] to deeply equal [ 'onRetry:unavailable', 'wait' ]`.

Vitest reported `Tests  2 failed | 70 skipped (72)`. The client still ignores the callback. The case where no callback is passed is covered by the existing client tests, which passed before this change (`101 passed` together with the service tests).

Green: the list query in `src/shared/erp/erp-client.ts` gained the optional `onRetry` field. The client calls it just before its single wait, with `rate_limited` for a 429 and `unavailable` for a 503. When and how long the client waits are unchanged.

- The same focused command reported `Tests  2 passed | 70 skipped (72)`.
- The client and service files together (`vitest run src/shared/erp/erp-client.test.ts src/modules/erp-sync/erp-sync.service.test.ts`) reported `Tests  103 passed (103)`.
- `pnpm typecheck` and `eslint src/shared/erp` passed.

Refactor: the callback's argument is named `ErpRetryKind`, defined as an `Extract` of `ErpFailureKind`. This ties it to the existing failure vocabulary, and the service can reuse it. Prettier formatted the touched files. The same two files reported `Tests  103 passed (103)`, and the typecheck and lint stayed clean.
