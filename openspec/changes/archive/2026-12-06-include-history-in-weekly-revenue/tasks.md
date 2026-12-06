## 1. SDD

- [x] 1.1 Record Kaio's decisions of 2026-12-05 in the task file, the prompt and the proposal:
  - D1: `not_covered` only for a week that ends before the coverage start;
  - D2: coverage starts on 2026-10-01 without spreadsheet history;
  - D3: spreadsheet receivables follow the customer's current seller.
- [x] 1.2 Write the delta spec for the weekly revenue over both sources and the chosen-week coverage rule.
- [x] 1.3 Pass gate 1 (independent review of the task, the prompt and this change) before any test or production code.

## 2. Red: the developer writes the failing tests

TDD runs without a pause between phases when every test passes (Kaio, 2026-12-05). A Red run must fail on an assertion, not on an import, a type or the environment.

- [x] 2.1 Coverage rule (service unit tests with a fake repository). They cover:
  - with history from 2025-01-06: `2026-09-21` accepted; `2025-01-06` accepted; `2024-12-30` refused with `not_covered` and a message naming `2025-01-06`;
  - with history from Thursday 2025-01-02: `2024-12-30` accepted and `2024-12-23` refused;
  - without history: `2026-10-05` and `2026-09-28` accepted, `2026-09-21` refused with a message naming `2026-10-01`;
  - an open or future week stays `open` and does not read coverage first;
  - a coverage start that moves between two calls changes the second answer;
  - the S1-16 tests that expected `2026-10-05` and `2026-09-28` to be refused, rewritten to the new rule.
- [x] 2.2 Revenue over both sources (repository integration tests on PostgreSQL). They cover:
  - a week before 2026-10-01 from the history only, with the previous week;
  - the week of 2026-09-28 joining history (2026-09-28, 2026-09-30) and ERP (2026-10-01, 2026-10-04);
  - the same title number in both sources, counted once with the ERP amount, both in the same week and with the spreadsheet copy in an earlier week (2026-09-22) than the ERP copy (2026-10-01), querying the spreadsheet week;
  - the week of the first loaded receivable with a previous week of 0 cents, read from the database;
  - an ERP row issued before 2026-10-01, never counted, and its history copy counted once;
  - a history receivable attributed to the customer's current seller and state;
  - a history receivable without a local customer left out;
  - the earliest history issue date, and nothing for an empty history table.
- [x] 2.3 HTTP contract (router unit tests and the access integration test):
  - the `not_covered` 400 with the coverage date in its detail;
  - through the real stack, `2026-09-21` refused with a detail naming 2026-10-01 while no history row exists, then a week before 2026-10-12 answered 200 once history rows are inserted, with the two states isolated so test order cannot change the coverage;
  - `SELLER` and `ADMIN` still refused, and anonymous requests answered 401;
  - the generated OpenAPI without "2026-10-12" (`src/app/create-app.test.ts`, the block that documents the route).

## 3. Green

- [x] 3.1 Add the coverage start read to the repository interface and the PostgreSQL repository.
- [x] 3.2 Replace `EARLIEST_WEEK_START` in the service with the coverage start rule (D1, D2), keeping the open-week check first.
- [x] 3.3 Union the two sources in the weekly revenue query with the 2026-10-01 cut and the title-number exclusion (D3 attribution unchanged).
- [x] 3.4 Update the OpenAPI descriptions and regenerate `openapi.json`.

## 4. Refactor

- [x] 4.1 Keep one name for the 2026-10-01 cut. Remove stale comments that mention 2026-10-12. Keep every test green.

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify` (typecheck, lint, tests, architecture, `spec:validate`, `openapi:check`, skills), `pnpm test:coverage`, `pnpm test:integration` and `pnpm build`, and record the output lines.
- [x] 5.2 Run `openspec validate include-history-in-weekly-revenue --strict`.
- [x] 5.3 Write `docs/changes/include-history-in-weekly-revenue.md` from `docs/templates/change.md`, with the ADR evaluation.
- [x] 5.4 Pass gate 2 (independent review of the diff), then prepare the pull request body with the research plan. The independent review ran before the merge of back #39 (2026-12-06), and the pull request carried the plan.

## 6. Review of 2026-12-06

- [x] 6.1 Without spreadsheet history before 2026-10-01, keep S1-16's rule: `2026-10-05`, `2026-09-28` and `2026-09-21` refused with `not_covered` and a detail naming `2026-10-12`, `2026-10-12` accepted (service unit tests and access integration test); with the history loaded, `2026-10-05` and `2026-09-28` still accepted.
- [x] 6.2 Match the spreadsheet title to the ERP title by number and customer code, with a repository integration test for a number reused by another customer.
- [x] 6.3 Cite ADR-0004 and S2-21 in decision 4 (D3) of the design, and record the residue of a partial first week with the history loaded.
