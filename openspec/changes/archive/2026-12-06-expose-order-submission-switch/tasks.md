## 1. SDD

- [x] 1.1 Review the proposal, delta spec and design and pass strict OpenSpec validation

## 2. Red

- [x] 2.1 Developer writes the failing tests: the read use case with and without the delivery, the router (exact body and 500 without the field), the application with `ERP_ORDER_WRITES` on and off, and the contract
- [x] 2.2 Run the tests and record the expected failures

## 3. Green

- [x] 3.1 Add the required `submissionEnabled` to the detail schema, with its description
- [x] 3.2 Compute `submissionEnabled` in the read use case from the injected delivery
- [x] 3.3 Mention `submissionEnabled` in the OpenAPI description of the read route and run `pnpm openapi:generate`
- [x] 3.4 Run the order tests until green

## 4. Refactor

- [x] 4.1 Review names and comments, keeping the tests green

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify` (includes typecheck), `pnpm test:coverage` and `pnpm build`
- [x] 5.2 Run `pnpm exec openspec validate --all --strict --no-interactive`
- [x] 5.3 Write `docs/changes/expose-order-submission-switch.md`, update the index and `docs/erp-sync-operations.md`
- [x] 5.4 Archive the change after explicit user confirmation. Archived by the session that reviewed the release from `develop` to `main`, on a decision Antonio delegated to it on 2026-12-06 ("decide, see if it makes sense"), not on a separate confirmation of the archive.
