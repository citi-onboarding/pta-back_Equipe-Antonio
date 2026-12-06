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
header is `customer_code,band,reason,reason_text,computed_on`, in that order
(S3-01, 2026-12-06). The list has no seller: the consumer joins the current
seller by `customer_code`, so a former seller never sees the customer through
the list (ADR-0004, RN-08).

- `customer_code` is the canonical buyer identifier. The spreadsheet adapter
  recognizes a capital C followed by four digits. Each confirmed active buyer
  with a prior billed order appears once, except buyers already 90 or more days
  without a billed order: RN-18 counts them as lost, so they leave the risk list
  and the training report counts them. Whether F27 shows them as lost is part
  of the handoff confirmation.
- `band` is `high` for the K highest scores of the calculation, `medium` for
  the next K, and `low` for the rest; ties go by customer code. K is a
  parameter, global or per current seller, provisionally 10 until the client
  confirms it.
- `reason` is a fixed code for the strongest signal that points to risk
  (`days_without_order`, `no_recent_order`, `gap_above_usual`,
  `interval_growing`, `spend_drop`, `order_count_drop`, `overdue_titles`,
  `overdue_growing`), and `reason_text` says it in Brazilian Portuguese for
  the screen.
- `computed_on` is the ISO calculation date. It is separate from the model's
  verified observation cutoff and at most 35 days after it.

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
- With the frozen legacy history, the real list never becomes current: the
  features are computed at the model's cutoff, which cannot pass the data, and
  the 35-day model age limit refuses an older list. A current list needs a
  current verified source and a retrained model.
- The S2-12 study did not confirm a gain over a simple rule: at the same
  number of flagged customers, a rule of 12 days or more without a billed order
  matched the model's high band. The S3-01 retraining compared both at the
  same weekly list size on the clean S2-10 history with K = 10: the model
  warned 16 lost customers at least 30 days ahead and the days rule 17, a tie
  by the margin fixed before the run. Until a rerun with the client's K says
  otherwise, the S3-02 list uses the days rule as its high band.
- F27 needs an explicit ingestion decision for the private file. The initial
  handoff is a local batch operation.

## Follow-up in Sprint 3

S2-12 closes as an exploratory study. The verified run and the real list for
F27 move to a Sprint 3 task; F16 and F28 also stay without real data until
then:

- Read the history from the S2-10 tables and the ERP sync instead of the
  spreadsheets, so the model and the portal share one cleaned history.
- Gate the run on no pending S2-10 order for the evaluated customers. S2-10
  leaves orders pending for reasons unrelated to churn (seller, product, or
  invalid item), and a missing order would make a customer look inactive.
- Read the production database from a local machine only with a read-only
  user, and check that new flow against ADR-0010.
- Count only exclusions dated up to the observation cutoff when deciding
  whether the history has gaps.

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
- [ADR-0010](0010-international-data-transfer-record.md)
