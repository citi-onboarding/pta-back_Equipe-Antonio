---
title: ADR-0004
status: proposed
date: 2026-11-26
owners: [Kaio Ruan da Silva Barros]
tags: [erp, synchronization, data-contract, customers, rn-08]
supersedes: null
superseded_by: null
---

# 0004: Seller assignment history: an append-only change log of customer sellers

## Context

The ERP exposes only a customer's current seller (`vendedor`). The local copy
built by S1-05 used to overwrite `customers.seller_code` on every update, so a
reassignment erased who served the customer before.

At the kickoff of 2026-11-25 the client decided that when a customer moves to
another seller, the former seller keeps seeing the period in which they served
that customer. This changes PRD rule RN-08 (a seller sees only their own
portfolio) and needs data the ERP cannot give back later: once the copy is
overwritten, the former seller's period cannot be rebuilt.

Later work (order visibility, dashboards, churn) will read this history, so its
shape becomes a durable data contract. Who sees what is not decided here; the
client still has to confirm whether the new seller sees the former seller's
history.

## Decision

Keep an append-only log of seller reassignments in `customer_seller_changes`:

- One row per detected change: `customer_code`, `previous_seller_code`,
  `new_seller_code`, `erp_changed_at` (the incoming record's `atualizadoEm`) and
  `detected_at` (the round clock). `erp_changed_at` dates the change only if the
  ERP updates `atualizadoEm` with it; otherwise it predates the change, which
  happened between the last round that still saw the previous seller and
  `detected_at`.
- A change is detected only while saving a customer page: the stored sellers of
  the page are read in one query, and a row is written for each customer whose
  incoming seller differs. A customer copied for the first time records nothing.
- The rows are written in the same transaction as the customer page and its
  checkpoint, so a failed page records no change and keeps the previous seller.
- Replays are idempotent without a unique key: a change is detected only
  against the stored seller, inside the page transaction and under the round
  lease, so saving the same page again finds the new seller already stored. A
  non-unique index on `customer_code` serves lookups.
- Every round reads all customers, without `atualizadoDesde`, so a seller
  change is compared even when the ERP keeps the customer's `atualizadoEm`.
- No foreign key to `customers`: the history must survive a rebuilt copy, and
  page order between resources must stay irrelevant, as for receivables.
- The migrations are additive and safe:
  `20261126000800_add_customer_seller_changes` creates the table, and
  `20261126000900_drop_customer_seller_change_unique_key` drops the unique key
  on (`customer_code`, `erp_changed_at`) that the first version had, replacing
  it with the lookup index. Dropping a unique key only relaxes a constraint.

Future changes must preserve: rows are never updated or deleted by
synchronization; the log is written atomically with the page that revealed the
change; and visibility rules are derived from the log, not stored in it.

## Consequences

### Positive

- A former seller's period with a customer is preserved from the moment the
  copy observes the change, and can feed RN-08 visibility later.
- Replays, failed pages and first copies do not create false history, and a
  change and its reversal carrying the same `atualizadoEm` are both kept.
- Seller changes are seen whether or not the ERP updates `atualizadoEm` with
  them.
- Periods with open and closed intervals can be derived from the log when a
  consumer needs them, without a second write path now.

### Negative

- Reading every customer costs about six extra requests per round against the
  shared quota. If the ERP owner (Lucas, through the PM) confirms that
  `atualizadoEm` changes with the seller, customers could return to incremental
  reads.
- A change and its reversal between two rounds (A → B → A) is not observable.
- Without a unique key, the database does not reject a duplicate row by itself;
  idempotency depends on the comparison running under the page transaction and
  the round lease, which every write path already uses.
- Reassignments that happened before the copy existed are not recoverable.
- Consumers must read two tables to know a customer's current and past sellers.
- Until the ERP owner (Lucas, through the PM) answers, whoever derives seller
  periods (RN-08) must use `detected_at` and order by `detected_at, id`.

## Alternatives considered

### Overwrite the seller only

Keep `customers.seller_code` as the single source. Rejected: the former
seller's period would be lost and cannot be rebuilt from the ERP, which exposes
only the current seller.

### Seller periods with open and closed intervals

Store one row per assignment with `started_at` and `ended_at`. Rejected for
now: it needs an extra update path to close intervals, and the same periods can
be derived from the change log when a consumer needs them.

### Derive periods later from receivables or orders

Infer who served a customer from the seller recorded on titles or orders.
Rejected: those records do not carry every reassignment.

### Keep a unique key on (`customer_code`, `erp_changed_at`)

The first version used it with insert-or-skip. Rejected after review: a change
and its reversal with the same `atualizadoEm` (A → B → A) lost the second row,
and a plain insert made the page fail on every later round.

### Unique key on (`customer_code`, `erp_changed_at`, `new_seller_code`)

Keeps A → B → A, but A → B → A → B with the same `atualizadoEm` would still
lose the last change. Rejected in favor of the comparison, which already makes
replays idempotent.

### Incremental customer reads

Read customers with `atualizadoDesde`, like products and receivables. Rejected
until the ERP owner confirms that `atualizadoEm` changes with the seller;
otherwise a reassignment is never seen.

## References

- OpenSpec change: `openspec/changes/erp-sync/` (requirement "Customer seller
  history" in `specs/erp-sync/spec.md`; decision and open questions in
  `design.md`; evidence in `tdd-evidence.md`)
- Change summary: `docs/changes/erp-sync.md`
- Operations guide: `docs/erp-sync-operations.md`
- ERP listing contract: `docs/erp-api-contract.md`
- Related ADR: [ADR-0003](0003-erp-integration-boundaries.md)
