---
title: ADR-0030
status: proposed
date: 2026-12-08
owners: [Kaio Ruan da Silva Barros]
tags: [privacy, triage, ai, retention]
supersedes: null
superseded_by: null
---

# 0030: Retain triage and AI costs after the PDF is purged

## Context

S2-13 stores customer PDFs in `triage_documents` with a 90-day `delete_after`
deadline, but its read restriction does not physically clear the bytes.
S2-14 records AI execution and cost separately; its user reference restricts
deletion. The 30 November privacy decision requires removing each PDF after
90 days while keeping the business and audit history.

## Decision

At or after `delete_after`, clear the PDF bytes and replace the stored
filename, including the copy in the result JSON, with `apagado`. Retain the
triage row, classification, result, steps and AI execution/cost rows. In
the retained result, the observation quoting a printed CNPJ that matches no
customer in reach becomes `CNPJ apagado` and a classified triage's `reason`,
written by the AI about the PDF, becomes `Motivo apagado` (S3-43-A2); results
purged before this rule are not rewritten. A
sourced order line's `printed_text` is also cleared at the same deadline,
while its other order line fields remain. The excerpts of `pending` and
`discarded` contract proposals (`contract_proposals.evidence`) are cleared at
the same deadline through S3-04's `purgeExpiredEvidence`; excerpts of a
proposal confirmed before its PDF expired follow the contract's retention
(ADR-0027). A scheduler call authorized only by the existing `SYNC_CRON_SECRET` runs daily;
the local command runs the same purge. The purge logs count and UTC timestamp
without document identifiers or personal data. Authorized readers can see the
purged triage and receive 410 for its file.

A user with AI executions remains protected from deletion by the existing
`ON DELETE RESTRICT` reference. Account offboarding is deactivation rather
than deletion. This ADR records that policy; implementing a deactivation
workflow belongs to a separate task.

## Consequences

### Positive

- PDF bytes leave the live database after the recorded deadline without
  erasing the triage result or AI cost history.
- Operators can repeat the daily purge and inspect count-only completion logs.
- Existing audit references remain stable when an account is deactivated.

### Negative

- Purged bytes cannot be recovered by rolling back application code.
- Historical backups may still hold earlier bytes until provider retention
  expires; this application purge does not alter backup retention.
- The `apagado` marker preserves enough metadata for an authorized history
  view but means the original file cannot be reviewed after the deadline.

## Alternatives considered

### Delete the triage row

Rejected because it erases the review history and breaks links from AI runs.

### Delete users who ran the AI

Rejected because the required AI execution and cost records must remain.
Deactivation preserves their reference and prevents further active use when
an account-offboarding flow is implemented.

## References

- [S3-15 OpenSpec](../../openspec/changes/purge-expired-triage-files/proposal.md)
- [S3-15 change summary](../changes/purge-expired-triage-files.md)
- [ADR-0015](0015-claude-pdf-triage-and-retention.md)
- [ADR-0016](0016-ai-run-governance-boundary.md)
- [ADR-0027](0027-contract-extraction-and-human-confirmation.md)
