## 1. SDD

- [x] 1.1 Record the extension of S3-35 (D5, D6 and D7 by Kaio on 2026-12-09) and the measurement of the findings.
- [x] 1.2 Write the proposal, the `document-triage` delta and the design; run `pnpm spec:validate`.
- [x] 1.3 Pass Gate 1 on the task prompt.

## 2. Red

- [x] 2.1 Developer writes the tests first: the instruction to look up a visible CNPJ, in `src/shared/ai/claude-document-analyzer.test.ts`.
- [x] 2.2 Developer writes the tests first: unmatched CNPJ looked up by the model falls back to the name search and selects none; unmatched CNPJ not looked up adds the observation; another portfolio gets the same observation; matched or absent CNPJ adds none; order with the ignored-instructions observation, in `src/app/document-triage-analysis.test.ts`.
- [x] 2.3 Run the narrowest tests and see each one fail on its assertion.

## 3. Green

- [x] 3.1 Add the lookup sentence to the classification instructions.
- [x] 3.2 Compute the unmatched-CNPJ observation and run the name-search fallback whenever the answered CNPJ matches nothing, selecting only from CNPJ matches.

## 4. Refactor

- [x] 4.1 Keep the customer resolution readable; tests stay green.

## 5. Consolidation

- [x] 5.1 Re-measure the lookups with the real model on the synthetic PDFs and record the result.
- [x] 5.2 Run `pnpm format:check`, `pnpm verify` (tests, typecheck, strict OpenSpec validation), `pnpm test:coverage` and `pnpm build`, and record each result.
- [x] 5.3 Write `docs/changes/look-up-document-cnpj.md`, pass Gate 2 and update the pull request body.
