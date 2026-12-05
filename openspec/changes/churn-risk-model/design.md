## Context

The pipeline is an offline Python analysis under `analysis/`. The order workbook provides an order date and a current status. Historical billing timestamps and status availability must be verified before accepting a formal churn result. The customer workbook represents a current snapshot. The receivable extract has limited observation coverage.

## Goals / Non-Goals

**Goals:** Establish a reproducible evaluation, a private F27 score artifact, and an aggregate account of the evidence available.

**Non-Goals:** Production inference, scheduled refresh, API changes, and database persistence.

## Decisions

1. Prefer a verified S2-10 source if its contract is available. It became available during review; S2-12 closes as exploratory on the spreadsheets, and the Sprint 3 verified run reads the S2-10 tables (ADR-0020). Otherwise, reuse the existing workbook and receivable parsing patterns. Compute revenue from line quantity and unit price, count distinct billed orders, and exclude unresolved identifiers from customer-level processing while reporting counts.
2. For title-based reconciliation, join on the exact order number and normalized customer code. An eligible matching title establishes the billing date only when the associated titles agree on one issue date and the lag is zero to three calendar days after the order date. Identical copies and installments issued on the same date establish one billed order. Quarantine ambiguous or missing matches and report counts. Preserve the validated order amount as the purchase-value feature.
3. Use causal snapshots and build the evaluation event cohort independently of the snapshots. Keep feature time separate from outcome time. Purge at least the label horizon before internal selection and held-out validation. Remove current customer attributes from historical features. Treat receivable payment history as observable through the documented cutoff.
4. Start with deterministic logistic regression and numeric preprocessing in a scikit-learn pipeline. Fit on the earlier training slice and choose the model and band thresholds on its later temporal slice. This keeps the first candidate interpretable and avoids tuning to the holdout. Report discrimination and early recall without implying probability calibration.
5. Use the same event-level denominator for both methods and publish exact counts. With whole-day dates, the strict greater-than-60-day baseline cannot fire 30 days before a 90-day event. Include its shorter-lead result for context on the operational rule. Recall alone does not separate the methods, so also compare them at the same number of flagged customers: count alerts below 90 days of inactivity, per-customer precision where the outcome is observed, and the median lead of correct alerts.
6. Normalize `ok` and `Ativo` to the same active value before comparing duplicate customer rows. Continue to quarantine other unspecified statuses and genuine conflicts.
7. Explain each score in Brazilian Portuguese using the strongest positive feature contribution when its value points to risk, and otherwise the recency. Stage sensitive artifacts alongside their final paths under the ignored data root, and validate the inputs and outputs before replacing files.

The title-based path can recover a billed order with name-only lines when the
full legal name uniquely matches the direct customer code in other lines of
the same order and the dated title sum corroborates the complete order total.
Normalize case and whitespace while preserving legal suffixes. An explicit
exploratory cutoff permits the safer comparison before the incomplete tail
without claiming that the earlier source is complete.

## Risks / Trade-offs

- Title reconciliation establishes individual billing dates. Formal validation also requires a verified observation cutoff and adequate coverage of the evaluated purchase history. Report gaps and withhold the score handoff when the model lacks valid input.
- Small or incomplete cohorts may leave the target or construction-company sensitivity non-evaluable. Report the event counts and observation bounds with the verdict.
- Quarantine remaining unconfirmed customer statuses and conflicts. Report their effect on scoring coverage.
- The F27 contract is an offline CSV with four named fields. Confirm compatibility with its owner as part of handoff.
