---
title: ADR-0020
status: proposed
date: 2026-12-02
owners: [data]
tags: [churn, analytics, data-contract]
supersedes: null
superseded_by: null
---

# 0020: Private churn scores handoff to F27

## Context

S2-12 trains and evaluates the churn model offline. F27 needs the score band,
reason, and calculation date to build the customer risk view. The handoff
contains customer-level data, and renewal of the scores depends on a source
that establishes historical billing dates and status availability.

## Decision

Publish the handoff as UTF-8 CSV at `analysis/data/churn/churn-scores.csv`. The
header is `customerCode,band,mainReason,scoredOn`, in that order.

- `customerCode` is the canonical buyer identifier. The spreadsheet adapter
  recognizes a capital C followed by four digits. Each confirmed active buyer
  with a prior billed order appears once.
- `band` uses `high`, `medium`, or `low` and the cutoffs frozen before final validation.
- `mainReason` is a nonempty explanation in Brazilian Portuguese.
- `scoredOn` is the ISO date of the scoring snapshot, drawn from the verified
  observation cutoff for that calculation.

Source and customer-level files live under the ignored `analysis/data/` tree.
The training command publishes a model only for a verified source with a usable
evaluation cohort. The scoring command requires that model and the verified
billing input it was trained with. Product acceptance also requires evaluation
of the 70% target against the matched baseline and confirmation of the handoff
with the F27 owner.

## Consequences

### Positive

- F27 receives a small file with a stable schema and plain-language reasons.
- Validation evidence can be reviewed through an aggregate report without exposing
  score rows or source records.

### Negative

- Scoring requires verified billing semantics and a coverage cutoff. The current
  workbook supports an exploratory result.
- F27 needs an explicit ingestion decision for the private file. The initial
  handoff is a local batch operation.

## Alternatives considered

### API or database publication in S2-12

This adds production storage, authorization, and an API dependency to the model
study. Those decisions belong to the downstream integration.

### Direct model artifact transfer

This couples F27 to the Python artifact format, model dependencies, and training
configuration. The CSV gives F27 the fields its view consumes.

## References

- [S2-12 OpenSpec](../../openspec/changes/churn-risk-model/proposal.md)
- [Customer churn risk specification](../../openspec/changes/churn-risk-model/specs/customer-churn-risk/spec.md)
- [S2-12 change summary](../changes/churn-risk-model.md)
- [Exploratory validation report](../../analysis/reports/churn-model.md)
