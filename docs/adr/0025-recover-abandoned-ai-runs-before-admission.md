---
title: ADR-0025
status: proposed
date: 2026-12-07
owners: [Kaio Ruan da Silva Barros]
tags: [ai, auditing, spending, recovery]
supersedes: null
superseded_by: null
---

# 0025: Recover abandoned AI runs before admitting work

## Context

ADR-0016 records model calls and protects admissions with a reservation backed by the shared spending ledger. A server restart can leave a run in `running` indefinitely. Its reservation can block every new triage, and its document can remain in `processing`. The preliminary budget check can refuse uploads before the final admission step runs.

The analyzer permits a retry of a sequence of up to four calls. A live run can therefore last more than ten minutes, especially with a configurable provider timeout. The age of the run alone is a poor signal of abandonment.

## Decision

Keep the governance and ledger in ADR-0016. Recover a running execution once it has been inactive for **more than ten minutes** by the database clock. Use its latest persisted activity, or its start time if it has no steps. Record activity before each paid model call. The analyzer checks that the call authorization is still current at dispatch.

Run recovery before both the pre-storage budget check and final admission. Each check holds the existing admission lock within its transaction. Recovery locks and rechecks a candidate run before marking it failed with `abandoned`, setting its end time and releasing the reservation. A linked document still in `processing` becomes `failed` in the same transaction and displays “A análise foi interrompida”. A failure in document recovery or admission rolls the transaction back.

Keep actual recorded usage and steps. A late response can add measured usage. If it was received but its usage cannot be recorded, preserve the larger conservative hold needed by the existing uncounted-usage policy. Late writes preserve the abandonment status and its original end time. A missing or terminal document does not prevent run recovery.

## Consequences

### Positive

- The next budget check can reclaim a stranded reservation even when the previous total would have rejected the upload.
- A run that is still recording progress retains its reservation, including runs that span multiple attempts.
- Administrators retain an audit trail and readers see a terminal document state with the interruption recorded.

### Negative

- Budget checks use additional short database operations. Recovery occurs when the next budget check runs, so an abandoned run can remain visible as running until then.
- A provider response that never reached the process may still be billed. There is no shared atomic transaction between the database and provider dispatch. The spending ledger remains an admission estimate.
- Native PostgreSQL integration is required to validate contention between independent sessions. There is no migration or new environment variable for this decision.

## Alternatives considered

### Recover by start time alone

A retrying or otherwise long-running execution could exceed ten minutes while still doing work. Durable activity provides a better cutoff without a schema change.

### Recover only during final admission

A full ledger can reject the upload at the preliminary check, preventing final admission from recovering the reservation.

### Schedule a separate recovery job

A separate job introduces a scheduler dependency and can leave new uploads blocked until it runs. Recovery within budget admission gives it the same lock and transaction as the spending decision.

## References

- [ADR-0016](0016-ai-run-governance-boundary.md)
- [S3-02 change summary](../changes/harden-document-triage.md)
- [OpenSpec design](../../openspec/changes/harden-document-triage/design.md)
- [D74 operating guidance](../erp-sync-operations.md#document-triage-upload-errors)
