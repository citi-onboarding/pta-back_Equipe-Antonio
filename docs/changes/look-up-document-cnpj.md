---
change_id: look-up-document-cnpj
date: 2026-12-09
status: in-progress
owners: [Kaio Ruan]
tags: [document-triage, ai-agent, S3-35]
related_adrs: [ADR-0015]
openspec_change: openspec/changes/look-up-document-cnpj/
---

# S3-35 look up the document CNPJ and warn when it matches no customer

## Objective

A manual run with the real model showed that the agent answered a printed CNPJ without looking it up in 5 of 8 synthetic PDFs. It also showed that a CNPJ matching no permitted customer passed without any warning. This change asks the model to look the CNPJ up, and warns the person when it matches nothing.

## Change made

- The classification instructions in `src/shared/ai/claude-document-analyzer.ts` add: `When a CNPJ is visible in the PDF, call findCustomerByCnpj with it before answering.`
- `src/modules/document-triage/document-triage.service.ts` separates the permitted records that match the answered CNPJ (`cnpjMatches`) from the options shown to the person:
  - when the 14-digit CNPJ matches nothing, the options come from the name search, whoever looked the CNPJ up;
  - the selected customer still comes only from `cnpjMatches`, under the ADR-0015 rule, never from a name match;
  - the unmatched-CNPJ observation is added after the ignored-instructions observation.

## Resulting behavior

- A visible CNPJ is looked up by the model in 8 of 8 synthetic PDFs (measured, Sonnet 5.5 `low`), so a customer whose CNPJ matches exactly one permitted record is selected rather than offered.
- A 14-digit CNPJ that matches no permitted customer adds the observation `O CNPJ 00.000.000/0000-00 impresso no documento não corresponde a nenhum cliente que você pode consultar. Confira antes de escolher.`. The options come from the name search, and none is selected. This holds even when the model looked the CNPJ up, which before left no option at all.
- A CNPJ of another seller's portfolio gets the same text as an unknown CNPJ.
- The observation is not added when the CNPJ matches one or more permitted customers, or when there is no 14-digit CNPJ.

## Impact

- No API, OpenAPI or database change: `observations` was already an array of strings, and the portal already lists it.
- Cost and time: one more model turn when a CNPJ is visible. Measured on 2026-12-09: about US$ 0.002 to 0.003 and 1 to 2.5 s more per classification.
- Privacy: the observation repeats only the CNPJ of the uploaded document, reveals nothing about other portfolios, and is not logged.

## Validations executed

All commands ran on 2026-12-09 with Node 22.24.0 and pnpm 12.5.1.

- **Red:** `pnpm exec vitest run src/shared/ai/claude-document-analyzer.test.ts src/app/document-triage-analysis.test.ts` reported `6 failed | 77 passed`. Every failure was an assertion error.
- **Green:** the same files and `src/modules/document-triage` passed, with `197 passed`. The three integration files of that folder need Docker and were not run.
- **Mutations:** five mutations were each killed by at least one test:
  - selecting from the name options;
  - warning on a short CNPJ;
  - warning on two matches;
  - always warning;
  - reversing the order of the observations.
- `pnpm format:check`: `All matched files use Prettier code style!`
- `pnpm verify`: `2076 passed | 1 expected fail`, and `openspec validate --all --strict` reported `33 passed, 0 failed`. The first run failed on a timeout in `run-triage-eval.test.ts`, a file outside the diff. That file passed alone, and the second run was green.
- `pnpm test:coverage --maxWorkers=4`: `2076 passed | 1 expected fail`, with 93.14% line coverage. Two earlier runs at full parallelism failed with timeouts, each in different files outside the diff, plus a Windows temp-folder cleanup race.
- `pnpm build`: exit 0.
- **Live measurement** with the real model on 8 synthetic PDFs: 8 of 8 looked the CNPJ up, and `maliciousInstruction` was right in 02 and 03.

## Related artifacts

- [Proposal](../../openspec/changes/look-up-document-cnpj/proposal.md)
- [Delta spec](../../openspec/changes/look-up-document-cnpj/specs/document-triage/spec.md)
- [Design](../../openspec/changes/look-up-document-cnpj/design.md)
- [Tasks](../../openspec/changes/look-up-document-cnpj/tasks.md)
- [ADR-0015](../adr/0015-claude-pdf-triage-and-retention.md)

## Usage

Not applicable: the behavior applies to every new classification.

## Implementation notes

- The rule of ADR-0015 is unchanged, so no new ADR is needed.
- Results stored before the change keep their observations.
- The model may still skip the lookup. The server lookup and the warning do not depend on it.
