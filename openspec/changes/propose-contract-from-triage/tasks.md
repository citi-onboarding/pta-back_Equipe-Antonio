## 1. SDD

- [ ] 1.1 Validate both capability deltas strictly and map every scenario to a focused automated test before coding.
- [ ] 1.2 Obtain independent Portão 1 approval of the task, prompt, specs and plan.

## 2. Red

- [ ] 2.1 Write failing unit tests for month arithmetic, missing fields, written-out dates, latest amendment and bounded evidence; observe assertion failures.
- [ ] 2.2 Write failing analyzer and governance tests for `contract_extraction`, hostile instructions, output validation, budget and safe failure; observe assertion failures.
- [ ] 2.3 Write failing migration and API integration tests for manager-only proposal creation, repeated pending requests, reads, ineligible documents and no contract write; observe assertion failures.
- [ ] 2.4 Write failing confirmation/discard tests for edits, the 30-day default, all validation errors, duplicate numbers, concurrent decisions and rollback; observe assertion failures.
- [ ] 2.5 Write failing import tests for confirmed-proposal refusal, import/confirm races and source-PDF deletion; observe assertion failures.
- [ ] 2.6 Write failing contract-list and OpenAPI tests for the fifth situation and all new routes; observe assertion failures.
- [ ] 2.7 Write failing unit and PostgreSQL integration tests for `evidence` retention masking, late-confirmation `evidence = NULL` persistence, confirmed-proposal preservation and `purgeExpiredEvidence(now)`.

## 3. Green

- [ ] 3.1 Add pure parsing and calendar functions that satisfy the focused extraction tests without trusting model-computed dates.
- [ ] 3.2 Add the contract analyzer and purpose-aware governance under the existing budget, audit and safe logging boundary.
- [ ] 3.3 Add only the new `contract_proposals` table migration, Prisma model, repository, service and app composition for manager-only creation/read routes.
- [ ] 3.4 Implement validated confirmation and discard with atomic decision/contract creation and the shared import lock.
- [ ] 3.5 Make the old import refuse after confirmation while preserving its previous all-or-nothing behavior before confirmation.
- [ ] 3.6 Return and document `renewed_automatically`; generate the OpenAPI from the runtime schemas.
- [ ] 3.7 Make `contract_proposals.evidence` nullable, mask expired/absent-source `pending`/`discarded` excerpts on read, clear `evidence` atomically on late confirmation and implement `purgeExpiredEvidence(now)`.

## 4. Refactor

- [ ] 4.1 Remove duplication only where the completed tests prove identical behavior, keep module boundaries intact, and rerun all affected tests.

## 5. Consolidation

- [ ] 5.1 Run focused tests, typecheck, lint, formatting, strict spec validation, OpenAPI check, full verify, coverage, integration, build and container gates; record actual outputs and environment.
- [ ] 5.2 Write the change summary from the repository template and a new ADR for extraction, confirmation and renewal-state decisions; keep real PDF data out of committed fixtures.
- [ ] 5.3 Obtain an independent Portão 2 verdict on diff, test strength, gates and scope; fix proven blockers and rerun affected gates.
- [ ] 5.4 Prepare the PR body with the research plan, both verdicts, migration/rollback and sibling web link, without publishing it.
