---
title: ADR-0027
status: proposed
date: 2026-12-07
owners: [Squad 08]
tags: [contracts, ai, review]
supersedes: null
superseded_by: null
---

# 0027: Extract contract terms provisionally and require manager confirmation

## Context

The S2-13 triage identifies a contract PDF and a verified customer. The S2-15 import creates contract records, whose dates drive notice deadlines. A wrong extracted date could therefore cause a missed renegotiation window. The PDF and any instruction inside it are untrusted data.

## Decision

The `contract_extraction` analysis uses the existing run budget and records safe steps. Its model call has no tools. Each proposed value must have a bounded PDF excerpt; an absent value stays null. The proposal persists in `contract_proposals`, never in `contracts`. A manager can correct every final contract term and choose one payment deadline if the PDF has several. The original evidence remains unchanged after a correction.

When a term is written in months from signature, the server uses the signature as the start if no separate start is stated. It advances that date by the stated calendar months, clamps the anniversary to the target month's last day, then subtracts one day for the final validity date. The proposal marks this date as calculated. An absent notice period stays null in the proposal; confirmation uses the extracted period when present, otherwise 30 days, unless the manager explicitly chooses another period. Notice must be strictly shorter than the validity interval.

Only a manager's confirmation creates a contract. Creation and marking the proposal confirmed share one database transaction. A discarded proposal creates no contract. Repeated decisions fail. The legacy import and confirmation take the same transaction-scoped advisory lock; once any proposal has been confirmed, legacy import refuses every write. The proposal retains its triage ID and original customer code without cascading relations because PDFs and customer rows can be removed while the decision and import guard must survive. Confirmation checks that the chosen final customer still exists.

After the recorded end date, a contract with automatic renewal is reported as `renewed_automatically`. Its stored end date and notice deadline are not advanced without a source term; the portal displays “Renovado automaticamente”.

## Consequences

### Positive

- A person confirms the fields that drive business notices.
- Source excerpts show what needs review without storing another full PDF.
- Import cannot overwrite a manager-confirmed record, including when confirmation and import race.

### Negative

- The proposal evidence requires access control and retention decisions for contract records.
- Model excerpts can be inaccurate; the manager must compare them with the original PDF.
- An automatically renewed contract has a descriptive status but no inferred new end date.

## Alternatives considered

### Create a contract directly from extraction

Rejected because it bypasses the human decision required by RN-10.

### Check the import guard outside its transaction

Rejected because confirmation could commit between the check and an upsert.

## References

- S3-04 task card and `openspec/changes/propose-contract-from-triage/`
- US-020, RN-10 and RN-11
