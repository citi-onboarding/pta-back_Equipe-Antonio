## 1. SDD

- [x] 1.1 Write the proposal, the `backend-foundation` delta spec, and the design
- [x] 1.2 Run `openspec validate database-tls-trust --strict`

## 2. Red

- [x] 2.1 Add `tests/delivery/database-certificate.test.ts`: the committed certificate is a valid Supabase root authority and holds no private key
- [x] 2.2 Add to `tests/delivery/dockerfile.test.ts`: the runtime stage copies `certs/` into the image
- [x] 2.3 Run both tests and confirm they fail for the expected reason
- [x] 2.4 Pause for the manager's confirmation

## 3. Green

- [x] 3.1 Add `certs/supabase-root-2021.crt`
- [x] 3.2 Copy `certs/` in the `runtime` stage of the Dockerfile
- [x] 3.3 Run the tests until they pass
- [x] 3.4 Pause for the manager's confirmation

## 4. Refactor

- [x] 4.1 Review the changed tests for duplication and naming; keep them green
- [x] 4.2 Pause for the manager's confirmation

## 5. Consolidation

- [x] 5.1 Document the verified `DATABASE_URL` form in the README
- [x] 5.2 Add an ADR from `docs/templates/adr.md` and its row in `docs/adr/README.md`
- [x] 5.3 Write `docs/changes/database-tls-trust.md` from `docs/templates/change.md` and update its index
- [x] 5.4 Run `format:check`, `verify`, `test:coverage`, `build`, `test:container`, and `openspec validate database-tls-trust --strict`
