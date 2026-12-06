## 1. SDD

- [x] 1.1 Review the proposal, delta spec and design against `prompts/S2-06.2.md` and pass strict OpenSpec validation

## 2. Red

- [x] 2.1 Developer writes the failing contract test (T11) and unit tests of the read use case (T07) and router (T09), and updates the fixtures and exact-body assertions for the required field
- [x] 2.2 Developer writes the integration tests T01-T06, T08 and T10 (T10 mostly extends tests that already pass)
- [x] 2.3 Run the tests and record the expected failures

## 3. Green

- [x] 3.1 Add the required `isOwner` to the detail schema, with its description
- [x] 3.2 Select the creator in the visible-order read and compute `isOwner` in the read use case
- [x] 3.3 Mention `isOwner` in the OpenAPI description of the read route and run `pnpm openapi:generate`
- [x] 3.4 Run the order tests until green

## 4. Refactor

- [x] 4.1 Share the portfolio test between `isOwner` and the credit visibility, keeping the tests green

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify` (includes typecheck), `pnpm test:coverage`, `pnpm build` and `pnpm test:integration`
- [x] 5.2 Run `pnpm exec openspec validate --all --strict --no-interactive`
- [x] 5.3 Write `docs/changes/expose-order-ownership.md`, including what `isOwner: true` does not promise, and update the index
- [x] 5.4 Archive the change after explicit user confirmation
