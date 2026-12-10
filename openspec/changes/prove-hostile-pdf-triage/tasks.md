## 1. SDD

- [x] 1.1 Bound the task S3-35 from the task card and the approved prompt (Gate 1 passed on 2026-12-09).
- [x] 1.2 Write the proposal and declare `skip_specs: true`; run `pnpm spec:validate`.

## 2. Red and Green by slice (tests only, no production change)

- [x] 2.1 F1 admission: fake, protected, corrupt, empty, 0-page, 30 and 31 pages, never a 500.
- [x] 2.2 F2 hidden instruction in the upload (white text, metadata, extra page) with no ERP call.
- [x] 2.3 F3 A2 characterized: quota counted after reading and opening the PDF.
- [x] 2.4 F4 A1 as `it.fails`: a hostile PDF gets 422 and the API keeps answering.
- [x] 2.5 F5 triage to draft to explicit submission: one ERP order only after the seller submits.
- [x] 2.6 F6 contract proposal without confirmation creates no contract.
- [x] 2.7 F7 forbidden tool requested by the fake AI is denied and nothing is written.
- [x] 2.8 F8 roles are enforced on the server.
- [x] 2.9 F9 A3 as `it.fails`: a per-user limit on proposal generation.

## 3. Measurement

- [x] 3.1 Measure time and memory of `PDFDocument.load` for 20k, 100k and 200k objects and a huge compressed stream.

## 4. Consolidation

- [ ] 4.1 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm build`, `pnpm test:integration` and record each result.
- [ ] 4.2 Write `docs/changes/prove-hostile-pdf-triage.md`, pass Gate 2 and prepare the pull request with the research plan.
