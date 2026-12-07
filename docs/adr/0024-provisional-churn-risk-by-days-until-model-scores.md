---
title: ADR-0024
status: proposed
date: 2026-12-07
owners: [back]
tags: [churn, business-rule, data-contract]
supersedes: null
superseded_by: null
---

# 0024: Provisional churn risk by days until model scores are imported

## Context

The risk list (US-027) must work before a usable model file exists. The offline
model (ADR-0020, still proposed) writes a private CSV, but the frozen legacy
history cannot produce a current list, and the S3-01 retraining tied with a
simple days rule. Screens depend on one response shape whichever source is in
use.

## Decision

- While `churn_scores` is empty, the API classifies active customers **on read**
  by days since the last issued title: 60 or more is `high`, 30 to 59 is
  `medium`. Nothing is stored for this rule.
- **Any** imported model row switches the whole list to the model. Sources are
  never mixed per customer, and `source` says which one is in use.
- Only the import writes `churn_scores`, replacing the whole set in one locked
  transaction. Band and reason are served as imported.
- The days rule has **no upper cut**: a customer 90 or more days without a title
  stays `high`, although RN-18 counts it as lost and the model file leaves it
  out. The two sources differ here on purpose (task owner, 2026-12-07).
- The cuts are the 60 and 30 days of the PRD. ADR-0020 says that, until a rerun
  with the client's K, the list should use the days rule that picks the K
  customers longest without an order as its high band. This decision does not
  follow that: the list has no K.
- Because the model has not beaten the days rule, **importing a model file is a
  team decision**, not a routine operation.

## Consequences

### Positive

- The list works from the first deploy, with no job and no model run.
- One contract for both sources; screens do not change when scores arrive.
- A concurrent import can neither mix two files nor mix sources in one read.

### Negative

- Missing history makes a customer look inactive under the days rule; the
  retraining left 20 customers out for pending history.
- A reversal title (negative amount) counts as a title: a recent one moves the
  last purchase forward and can hide an inactive customer.
- Old model scores never expire. The weekly refresh of RN-20 is operational, and
  `scoredOn` shows the age.
- An empty file is refused, so returning to the days rule means deleting the
  rows of `churn_scores` by hand.

## Alternatives considered

### Store the days rule in `churn_scores` with a scheduled job

It would go stale every day, need scheduling, and make "is there a model?"
ambiguous.

### Fall back to the days rule per customer without a model score

Two meanings of `high` in one list, and no single calculation date.

### Cut the days rule at 90 days

It would drop the customers the manager most wants to call. The task asks for 60
days or more.

## References

- [OpenSpec change](../../openspec/changes/archive/2026-12-07-add-churn-risk-list/proposal.md)
- [ADR-0020](0020-private-churn-scores-handoff-to-f27.md)
- [ADR-0008](0008-recife-business-calendar.md)
