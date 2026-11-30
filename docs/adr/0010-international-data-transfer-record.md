---
title: ADR-0010
status: accepted
date: 2026-11-30
owners: [AntonioNetoG]
tags: [privacy, lgpd, hosting, ai]
supersedes: null
superseded_by: null
---

# 0010: A maintained record of personal data sent abroad

## Context

ADR-0005 put the database on Supabase (`us-east-1`) and the API on Railway in
the United States, and recorded that this is an international transfer under
LGPD art. 33 that "the privacy documentation must cover". ADR-0009 moved the
portal to Vercel, and the document triage of Sprint 2 (S2-13) sends uploaded
PDFs to the Anthropic API. No privacy document existed in the repository.

On 2026-11-30 the providers' published data processing addenda were checked.
All four rely on the European Union standard contractual clauses, and none of
them mentions the LGPD, the ANPD or the standard clauses of Resolution CD/ANPD
19/2024. The legal basis for the transfer is a decision for DistriLux, the
controller, and is outside the authority of this repository.

ADR-0005 also lists "customer contacts copied from the ERP" among the data
sent abroad. The ERP customer contract has no contact fields, so the
synchronization stores none.

## Decision

- `docs/privacy/international-data-transfer.md` is the single record of the
  personal data this system stores or sends outside Brazil: the data, the data
  subjects, where it goes, why, for how long, the provider's addendum, and the
  open decisions with who owns each one.
- A change that adds a provider, sends a new category of personal data to an
  existing provider, or changes a retention period updates that record in the
  same pull request.
- The record states facts with their sources and does not choose the legal
  basis of art. 33. That choice, and the contracts with the providers, stay with
  DistriLux.
- This ADR corrects the data listed in ADR-0005: today no customer contact is
  copied from the ERP. The other decisions of ADR-0005 stand.

## Consequences

### Positive

- Reviewers can check a new provider or data field against one list.
- DistriLux receives an inventory it can use for its record of processing
  operations (LGPD art. 37) and its transparency notice.
- The open legal points are visible instead of implied by ADR-0005.

### Negative

- The record goes stale if pull requests skip it; reviewers must ask for it.
- Until DistriLux decides the open points, real personal data reaches providers
  without a transfer mechanism that names the LGPD.

## Alternatives considered

### Add the text to ADR-0005

ADR-0005 is accepted, and accepted ADRs are not rewritten (`docs/adr/README.md`).

### Choose the legal basis in this ADR

The controller decides the basis and signs the contracts. The team can only
describe the options.

### Keep the text outside the repository

A file outside Git would not be reviewed with the changes that make it stale.

## References

- [International transfer of personal data](../privacy/international-data-transfer.md)
- [ADR-0005: Hosting on Railway and Supabase](0005-hosting-on-railway-and-supabase.md)
- [ADR-0009: The portal is hosted on Vercel, not Railway](0009-portal-hosting-moves-to-vercel.md)
- [LGPD, Lei 13.709/2018](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709compilado.htm)
- [Resolution CD/ANPD 19/2024](https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd/resolucao-cd-anpd-no-19-de-23-de-agosto-de-2024)
