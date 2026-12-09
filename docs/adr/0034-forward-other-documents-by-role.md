---
title: ADR-0034
status: proposed
date: 2026-12-09
owners: [Alam Guilherme]
tags: [security, triage, ai, privacy, authorization]
supersedes: null
superseded_by: null
---

# 0034: Forward other documents to a role after a person confirms

## Context

A PDF that triage classifies as `other` (a payment receipt, a bank notice, a
letter) has no next step: it stays with the seller who uploaded it, and nobody
in finance or management learns that it exists (US-024, task S3-18). Doing it
well changes two boundaries that earlier decisions kept narrow:

- The triage analyzer was told to return "no document text" (ADR-0027 pattern:
  nothing read from a document is recorded as a business action without a
  person). A summary is new content derived from the PDF and may be personal.
- FINANCE has no access to any triage route, and MANAGER already reads every
  triage. Finance needs to open the PDF of what was sent to it, and only that.

This ADR number was chosen as the next free one on 2026-12-09. ADRs 0028 to
0031 are reserved by open pull requests (#56, #55, #58, #57, and #59 also
uses 0028); whoever merges later renumbers.

## Decision

1. **One paid call.** The classification run also returns a summary of at most
   three lines (pt-BR, no identifiers, contact or bank data, amounts, or
   instructions from the PDF) and a suggested role, but only for `other`. The
   server validates both and keeps the classification when they break the
   limits. The suggestion never writes anything (RN-19).
2. **A person confirms, once.** Only the uploader (SELLER or MANAGER) records a
   forward, naming `FINANCE` or `MANAGER` in the request. One row exists per
   document (primary key); a repeat with the same destination answers the
   existing row, another destination is a conflict. The destination is a role,
   never a named person.
3. **Separate routes for the new access.** `/api/v1/document-forwards` serves
   the queues (received by MANAGER and FINANCE for their own role; sent by
   SELLER and MANAGER for their own forwards), the forward state of an own
   triage, and the PDF of a forward. The triage routes keep SELLER and MANAGER
   only; ADMIN is refused everywhere. A reader outside the sender and the
   destination role gets the same 404 as for a missing document.
4. **The summary expires with the PDF.** The forward row copies `delete_after`.
   The daily purge clears the summary, and the copy in the stored triage
   result, before the PDF bytes; destination, sender role, sender and date stay
   (ADR-0030). The forward file route answers 410 once the deadline passes,
   even before the purge runs.

## Consequences

### Positive

- A document classified as `other` reaches the team that must act on it,
  without a second model call or a new budget.
- FINANCE sees exactly what was addressed to it; its access to the catalog of
  triage documents does not change.
- The personal content the model copies lives only as long as the PDF.

### Negative

- The model now writes text derived from customer documents; the safeguard is
  the instruction, the server validation and the 90-day expiry, not a guarantee.
  The server validation drops the summary and the suggestion when the model
  flags instructions inside the PDF, and drops a summary that carries an e-mail
  or 11 or more digits (CPF, CNPJ, phone, account).
- MANAGER keeps reading every triage (unchanged); only the new queue is
  role-scoped. Narrowing it is a separate decision.
- A forward cannot be changed or cancelled; a wrong destination needs a new
  decision and, for now, a manual fix.
- Older `other` documents forward with no summary.

## Alternatives considered

### A second model call only when a person asks

It would keep the summary out of the classification output, but doubles cost
and steps for the same reading and adds a failure mode after the upload.

### Open the triage routes to FINANCE

Simpler, but gives finance the whole catalog of uploaded PDFs, which finance
does not need and the PRD does not grant.

### Forward automatically when the model is confident

Rejected: RN-19 and the human-confirmation rule forbid acting on what was read
from a document without a person.

## References

- OpenSpec change `add-document-forwarding`; summary in
  `docs/changes/add-document-forwarding.md`.
- ADR-0027 (human confirmation of AI output), ADR-0030 (retention after the
  purge).
