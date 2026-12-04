## 1. SDD and review

- [x] 1.1 Reconcile every `legacy-history-load` scenario and S2-10 checklist item with `tasks/S2-10/S2-10-prompt.md` test matrix; record the mapping and all material decisions.
- [x] 1.2 Validate the complete change with `openspec validate --strict` and obtain an independent Portão 1 `PASSA` before writing tests or production code.
- [ ] 1.3 Record the proposed historical table/CSV field contract for S2-11/S2-12 review before committing the migration; keep business-uncertain seller and title rows quarantined. Their consumer acceptance remains a PR/coordination dependency.

## 2. Red: preparation and audit

- [x] 2.1 Write synthetic Python tests for the three-file happy path, full source validation, empty input, canonical dates/cents/status/quantity and formula totals; run the narrow test and record assertion failures.
- [x] 2.2 Write synthetic Python tests for ERP-confirmed customer/product/seller matching, ambiguous rows, duplicate safeguards, cancellation, title cutoff/conflicts/reversals and balanced issue counts; run and record assertion failures.
- [x] 2.3 Write synthetic CLI tests for a stable generation manifest, changed snapshot/file rejection, failed publication preserving the prior generation and privacy allowlists; run and record assertion failures.

## 3. Green and Refactor: preparation

- [x] 3.1 Implement the smallest reusable `analysis/clean-history.py` preparation path to satisfy the first synthetic tests without changing diagnostic CLI behavior.
- [x] 3.2 Implement safe identity resolution, duplicate/status/title decisions and line-level issues with the approved quarantine policy; run each focused Python test.
- [x] 3.3 Implement complete generation staging, manifest checks and safe publication; run each focused CLI test.
- [x] 3.4 Refactor proven duplication without changing behavior, keep diagnostic output stable and rerun the relevant Python tests.

## 4. Red: persistence and command

- [x] 4.1 Write PostgreSQL integration tests for a migrated database with empty ERP tables, natural-key uniqueness, identical rerun, changed-payload refusal, canceled flags, title cutoff and linked counts; run and record assertion failures.
- [x] 4.2 Write integration tests for full rollback, fixed-code failed/interrupted runs and concurrent writers; run and record assertion failures.
- [x] 4.3 Write command/preflight tests for missing/malformed CSVs, empty generation, dry run with zero writes, production confirmation refusal, safe host-only output and backup-guard refusal; run and record assertion failures.

## 5. Green and Refactor: persistence and command

- [x] 5.1 Add Prisma models and a new migration containing only `CREATE TABLE` statements for history orders/items/receivables/issues/linked counts; generate the client and satisfy the fresh-DB schema tests.
- [x] 5.2 Implement validated preflight and the testable load command, then wire `scripts/load-history.ts` and the `pnpm history:load` script; satisfy dry-run and production-guard tests.
- [x] 5.3 Implement exclusive transactional persistence and fixed-code run outcomes; satisfy repeatability, rollback, concurrency and linked-count integration tests.
- [x] 5.4 Refactor proven duplication/readability without changing behavior and rerun the focused tests and typecheck.

## 6. Consolidation and independent verification

- [x] 6.1 Add the new synthetic Python test invocation to `.github/workflows/ci.yml`; verify `git check-ignore` covers all original/generated client files and `git status` contains none of them.
- [x] 6.2 Write and rehearse `docs/operations/history-load-production.md` on a fresh disposable database, including verified backup, migrations, dry run, guarded first and second load, count SQL, failed-backup refusal and rollback recovery. Record actual aggregate outputs without personal data.
- [x] 6.3 Run `pnpm format:check`, `pnpm verify` (including typecheck), `pnpm test:coverage`, `pnpm test:integration`, `pnpm build`, `pnpm test:container`, the Python analysis tests and strict OpenSpec validation; record commands, environment and observed results.
- [x] 6.4 Write `docs/changes/load-legacy-history.md` from the required template, evaluate an ADR for the durable history identity/run contract, and complete `citi-verify-scope`/`citi-close-change` evidence.
- [ ] 6.5 Obtain an independent Portão 2 diff review and correct only proven blockers; rerun affected gates before the one allowed conference. Prepare the PR body with the plan, two verdicts, aggregate counts, rollout and remaining business decisions, without pushing or opening a PR unless Kaio asks.

## 7. Antonio's review corrections (2026-12-03)

- [x] 7.1 Refuse a generation that drops an accepted order, item or title, or whose newly accepted line collides with a stored one, as `conflict` without deleting anything (D38, D54); integration tests (a) to (e) and a Python case for the seller-spelling duplicate rule.
- [x] 7.2 Record a transaction deadline (`P2028`) as `timeout` and print only the `P####` code.
- [x] 7.3 Renumber the ADR to 0018 (D43) and record the refusal, the duplicate rule and the undo procedure.
- [x] 7.4 Add the "Undo one load" SQL (D53), the conflict and timeout outcomes, and the same-files and same-snapshot rule to the production guide.
- [x] 7.5 Rehearse with the real volume on a disposable in-memory database and record aggregate counts and the projected production time (D37).
