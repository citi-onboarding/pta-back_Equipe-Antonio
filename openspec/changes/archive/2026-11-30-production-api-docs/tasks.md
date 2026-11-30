## 1. SDD

- [x] 1.1 Write the proposal, the `backend-foundation` delta spec, and the design
- [x] 1.2 Run `openspec validate production-api-docs --strict`

## 2. Red

- [x] 2.1 Developer writes tests in `src/app/create-app.test.ts`: with `NODE_ENV=production`, `GET /openapi.json` and `GET /docs/` respond `404` with Problem Details and without the contract or the page
- [x] 2.2 Developer writes a test that, with `NODE_ENV=production`, `GET /health/live` responds `200` and anonymous `GET /api/v1/auth/me` responds `401`
- [x] 2.3 Developer writes a test in `src/shared/config/env.test.ts` that the `TRUST_PROXY_HOPS` startup error names Railway and not Vercel
- [x] 2.4 Run the narrowest tests and confirm the new production tests fail for the expected reason, while the existing `test`-environment documentation tests pass
- [ ] 2.5 Pause for the manager's confirmation

## 3. Green

- [x] 3.1 Register `/openapi.json` and `/docs` only outside production in `src/app/create-app.ts`
- [x] 3.2 Change the `TRUST_PROXY_HOPS` error message in `src/shared/config/env.ts` to name Railway
- [x] 3.3 Run the narrowest tests until they pass
- [x] 3.4 Pause for the manager's confirmation

## 4. Refactor

- [x] 4.1 Review the changed code and tests for duplication and naming without changing behavior; keep all tests green
- [x] 4.2 Pause for the manager's confirmation

## 5. Consolidation

- [x] 5.1 Add an ADR from `docs/templates/adr.md` that records the portal on Vercel and points to ADR-0005 of `pta-web`, and add its row to `docs/adr/README.md`
- [x] 5.2 Update the README endpoint table to say `/openapi.json` and `/docs` are not served in production
- [x] 5.3 Write `docs/changes/production-api-docs.md` from `docs/templates/change.md`
- [x] 5.4 Make the production container smoke test (`scripts/test-container.mjs`) expect `404` from `/openapi.json` and `/docs/`, because the `runtime` image runs with `NODE_ENV=production`; keep `200` for `/health/live` and `/health/ready`
- [x] 5.5 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm build`, and `pnpm test:container`
- [x] 5.6 Run `openspec validate production-api-docs --strict`
- [x] 5.7 Archive the change only after the manager's explicit confirmation, after the merge
