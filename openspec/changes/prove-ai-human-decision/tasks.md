## 1. SDD

- [ ] 1.1 Proposal, specs and design; `openspec validate --strict`.

## 2. Red (developer writes the tests)

- [ ] 2.1 Contract decisions T01-T06 and `it.fails` T10 (S3-39-A1).
- [ ] 2.2 PDF draft T08 and `it.fails` T11 (S3-39-A2).

## 3. Green

- [ ] 3.1 S3-39-A1: queue per document; T10 without `.fails`, unit T15.
- [ ] 3.2 S3-39-A2: `reviewConfirmed` at submission; T11 without `.fails`, T12-T14, T16, OpenAPI.

## 4. Refactor

- [ ] 4.1 Review the diff for duplication without changing behavior.

## 5. Consolidation

- [ ] 5.1 Tests, typecheck, `openspec validate --strict`.
- [ ] 5.2 ADR-0037 and `docs/changes/prove-ai-human-decision.md`.
