---
change_id: harden-document-triage
date: 2026-12-07
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [triage, ai, reliability, privacy]
related_adrs: [ADR-0016, ADR-0025]
openspec_change: openspec/changes/harden-document-triage/
---

# S3-02 · Production-ready document triage

## Objective

Recover interrupted analysis and its spending reservation so later uploads can proceed. Give operators a safe diagnostic for invalid server-built results and avoid parsing PDFs when analysis is unavailable.

## Change made

The pre-storage and final admission checks recover stale runs under the same PostgreSQL advisory transaction lock used to reserve spending. Recovery rechecks durable activity under the run row lock and fails any linked processing document in the transaction. The recorder logs activity before model work and the analyzer verifies freshness at dispatch. Terminal outcomes survive late writes. Usage that is measured continues to count. A late response with uncounted usage retains a conservative hold.

The upload validates each server-built result before sending it. Schema mismatches leave a failed document and return generic 500 Problem Details. With triage unavailable, the upload discards a bounded body without parsing or retaining the PDF. OpenAPI and D74 document both paths.

## Resulting behavior

- An execution inactive for more than ten minutes can be recovered on the next budget check. Its processing document shows “A análise foi interrompida” and the released reservation becomes available for admission.
- A schema mismatch logs `TRIAGE_RESULT_SCHEMA_INVALID`, the document ID and safe schema paths. The result payload and provider content stay out of the diagnostic.
- A permitted upload while triage is unavailable receives 503 within the 10,065,536-byte body limit. A request exceeding that limit receives 413.

## Impact

The schema and migrations stay unchanged. Role checks and human confirmation remain in the existing paths. A deployed previous application can read recovered terminal rows. The production switch remains under Antonio's control.

## Validations executed

- TypeScript typecheck and build, ESLint, `scripts/check-openapi.ts` and strict OpenSpec validation succeeded using the existing dependency tree under Node 22.23.5. OpenSpec reported 22 passed and 0 failed.
- The targeted Vitest run passed 85 tests. The final Vitest coverage run passed 1,622 tests with 93.59% line coverage. The architecture suite passed 3 tests. Prettier reported that all matched files use the expected style.
- 65 repository and HTTP integration tests passed with the Prisma PostgreSQL adapter and migrated PGlite. Native Testcontainers could not reach the Docker engine. The native contention test that observes two independent PostgreSQL sessions remains pending.
- The frozen pnpm installation could not complete because required registry metadata was unavailable offline and external DNS was unavailable in the session.

## Related artifacts

- [OpenSpec proposal](../../openspec/changes/harden-document-triage/proposal.md)
- [Design](../../openspec/changes/harden-document-triage/design.md)
- [Scenarios and tasks](../../openspec/changes/harden-document-triage/tasks.md)
- [ADR-0016](../adr/0016-ai-run-governance-boundary.md)
- [ADR-0025](../adr/0025-recover-abandoned-ai-runs-before-admission.md)
- [D74 operations](../erp-sync-operations.md#document-triage-upload-errors)

## Usage

Operators can check recovered runs at `GET /api/v1/agent-runs` with ADMIN access, and document readers see interruptions in the ordinary triage detail.

## Implementation notes

A later admission can reclaim a stale reservation without knowing about a provider request whose response never reached the service. The application ledger remains an estimate. ADR-0016 remains the accepted historical record. ADR-0025 records this recovery policy for review.
