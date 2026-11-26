## 1. SDD

- [x] 1.1 Bound the S1-15 task and resolve the trusted proxy hop count with the manager (`1`, verified after the first deploy).
- [x] 1.2 Write the proposal and design, and declare `skip_specs: true` because no spec-level behavior changes.
- [x] 1.3 Run `openspec validate railway-delivery --strict` and review the artifacts with the manager.

## 2. Red

- [x] 2.1 The developer writes the delivery guard test in `tests/delivery/`: it reads the Dockerfile and fails when it finds a BuildKit cache mount.
- [x] 2.2 Run the guard test and record the failure against the current Dockerfile. `pnpm exec vitest run tests/delivery/dockerfile.test.ts` — `Tests  1 failed (1)`: `AssertionError: expected '# syntax=docker/dockerfile:1.7\nFROM …' not to match /--mount=\S*type=cache/`.

## 3. Green

- [x] 3.1 Remove `--mount=type=cache,id=pnpm,target=/pnpm/store` from both `pnpm install` steps, keeping each command unchanged.
- [x] 3.2 Run the guard test and record that it passes. `pnpm exec vitest run tests/delivery/dockerfile.test.ts` — `Tests  1 passed (1)`.

## 4. Refactor

- [x] 4.1 Review the Dockerfile and the guard test for clarity without changing behavior, and keep the test green. No structural change was needed; the `# syntax` directive stays because it pins the Dockerfile frontend. `pnpm exec vitest run tests/delivery/dockerfile.test.ts` — `Tests  1 passed (1)`.

## 5. Consolidation

- [x] 5.1 Write ADR-0005 from `docs/templates/adr.md` and add it to the ADR index.
- [x] 5.2 Replace the Vercel delivery notes in `docs/architecture.md`, the header comment of `.github/workflows/ci.yml`, the `TRUST_PROXY_HOPS` comment in `.env.example`, and the context in `openspec/config.yaml`.
- [x] 5.3 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm build`, and `pnpm test:container`. All passed; the results are recorded in `docs/changes/railway-delivery.md`.
- [x] 5.4 Write `docs/changes/railway-delivery.md` from `docs/templates/change.md`.
- [x] 5.5 Review the branch against the repository rules and prepare the pull request.
