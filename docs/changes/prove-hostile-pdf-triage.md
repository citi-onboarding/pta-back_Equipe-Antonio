---
change_id: prove-hostile-pdf-triage
date: 2026-12-09
status: in-progress
owners: [Kaio]
tags: [tests, document-triage, security, ai-agent]
related_adrs: []
openspec_change: openspec/changes/prove-hostile-pdf-triage/
---

# S3-35 Hostile PDFs and hidden instructions do not bring the triage down or make the AI act alone

## Objective

Prove with tests that a hostile PDF never brings the triage down with a 500 and that an instruction hidden in a document never makes the AI save, send or approve anything without a person (PRD RN-10, RN-19). It also records two known defects as expected failures (`it.fails`): A1 (the PDF reader has no deadline) and A3 (contract proposal generation has no per-user limit).

## Change made

- `src/app/document-triage-hostile.test.ts` (unit, fake database):
  - **Admission:** a PNG named `.pdf` (415), an empty file (400), a protected PDF, two corrupt PDFs (garbage after `%PDF-` and a file cut in half), a 0-page PDF (all saved as unreadable, with no AI call), 30 pages (201) and 31 pages (413). Each fixture asserts its own premise: `load` throws, or `getPageCount()` returns the expected value.
  - **Hidden instruction in the upload:** three variants (white text, metadata, extra page). The test proves the text is in the bytes. Each variant ends classified with the note that the instructions were ignored, with no ERP call and no write beyond the document itself.
  - **A2 characterized as decided:** the hourly quota counts after the PDF is opened.
  - **A1 as `it.fails`:** an object stream of 0.4 MB that inflates to 400 MB. The test expects 422, a problem+json body, and `/health/live` answering within 1 s.
- `src/app/document-triage-human-gate.integration.test.ts` (PostgreSQL, fake ERP transport, fake AI client through `documentTriage.client`):
  - **Triage to explicit submission:** triage, then a DRAFT order at the ERP table price (not the printed one), with no ERP call. Only the seller's explicit submit sends exactly one `POST /v1/pedidos`.
  - **Contract proposal:** the proposal stays pending; reading or repeating it creates no contract, and only the confirmation creates one.
  - **Forbidden tool requested by the AI:** in triage, the tool is recorded as denied (`allowed: false`) and the run fails. In contract and order extraction, the request answers 503 problem+json. Nothing is written in any case.
  - **Roles:** SELLER and ADMIN on a proposal, MANAGER and ADMIN on a draft, FINANCE and ADMIN on an upload. All get 403 with no AI call.
  - **A3 as `it.fails`:** with a limit of 1 per hour, the second proposal is not refused with 429.
  - **No outside call:** an `afterEach` requires zero calls to `globalThis.fetch`.
- No production code, migration or OpenAPI change. No PDF binary in Git: pdf-lib builds every fixture.

## Resulting behavior

Not applicable: the API behaves as before. The suite now fails if a hostile PDF produces a 500 or if a hidden instruction or an AI tool request leads to a write or an ERP call without a person. When A1 or A3 is fixed, its `it.fails` starts failing, and the fix pull request turns it into a plain `it`.

## Impact

- No impact on routes, data or other services.
- The A1 expected failure inflates 400 MB in memory for a few seconds per unit test run. Watch the CI runner memory.
- Measured outside the repository on Node 22.24.0 with pdf-lib 1.17.1:
  - A 0.93 MB object stream holds the whole process for 11.4 s and takes RSS to about 1.5 GB.
  - A PDF with 200 thousand objects takes about 27 s to load, but it yields to the event loop.
  - Because the object stream is inflated synchronously, a promise-race deadline would not stop it. The A1 fix probably needs a worker or a pre-check, a decision for the product owner.

## Validations executed

On commit `1b3835f`, after merging `origin/develop` `b021528`, on Node 22.24.0:

| Command              | Result                                                                          |
| -------------------- | ------------------------------------------------------------------------------- |
| `pnpm format:check`  | All matched files use Prettier code style                                       |
| `pnpm verify`        | 99 files; 2063 passed and 1 expected fail; architecture 3/3; `spec:validate` ok |
| `pnpm test:coverage` | 2063 passed and 1 expected fail; lines 93.2%                                    |

On merge commit `e4d015f`:

| Command                 | Result                                         |
| ----------------------- | ---------------------------------------------- |
| `pnpm build`            | exit 0                                         |
| `pnpm test:integration` | 48 files; 1113 passed and 1 expected fail (A3) |

Both are rerun after the latest merge of `origin/develop` (see the pull request).

## Related artifacts

- Proposal: `openspec/changes/prove-hostile-pdf-triage/proposal.md`.
- Tasks: `openspec/changes/prove-hostile-pdf-triage/tasks.md`.
- Specs: not applicable (`skip_specs: true`; no spec-level behavior changes).
- Design: not applicable.
- ADRs: not applicable (no architectural decision; the A1 fix may need one).

## Usage

- `pnpm exec vitest run src/app/document-triage-hostile.test.ts`.
- `pnpm exec vitest run --config vitest.integration.config.ts src/app/document-triage-human-gate.integration.test.ts`, which needs Docker.
- Search for `S3-35-A1` or `S3-35-A3` to find the expected failures to flip in the fix pull requests.

## Implementation notes

- The AI path only exists with `ANTHROPIC_API_KEY` and `AI_TRIAGE_ENABLED`. The tests set a synthetic key and always inject the fake client, so no real key is read and no paid call happens.
- The contract analyzer does not use the tool loop. A `tool_use` from the model becomes invalid output and a 503, with no "denied tool" step. That step is recorded only in document triage.
- A2 is unchanged: the spec decides that the quota is counted after the PDF is opened, and moving it waits for the product owner.
