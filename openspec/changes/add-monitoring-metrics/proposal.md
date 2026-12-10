## Why

The sales manager needs to measure whether the portal reduces retyping and whether triage and churn contacts produce results (PRD §3.2/3.3 and §7.6, task S3-19, F31). Today the data exists in scattered tables, the ERP order total is not stored anywhere, and nothing tells a true zero from missing data.

## What Changes

- New read-only route `GET /api/v1/monitoring-metrics?from=YYYY-MM&to=YYYY-MM`, MANAGER only, answering per Recife month four aggregate indicators with their coverage:
  - portal orders confirmed in the ERP over the ERP order total of the same month (integer basis points, never a percent without a complete ERP count);
  - credit blocks, finance decisions by the decider's role, and the pending finance stock now;
  - triage fields corrected by a person, for PDF orders and for contracts;
  - churn contacts and the contacted customers that bought again afterwards (temporal association, never causal).
- Missing data is `null` with a reason, never `0`; every source states since when it is measured.
- The ERP synchronization round gains a final counting step that reads the ERP order listing forward, at most 5 pages per round, and persists a monthly count (no backfill).
- The contract proposal confirmation stores how many of its confirmable fields the person changed (a count only, never values).
- New migration (additive): `erp_order_month_counts`, `erp_order_count_state`, `contract_proposals.corrected_fields`.
- Out of scope: external BI, spreadsheet or PDF export, personal data in events or logs, causal inference, ERP order items, churn model changes, mobile, any change to decisions, credit or permissions, backfill of the ERP count or of past corrections. The screen is the web part of S3-19.

## Capabilities

### New Capabilities

- `monitoring-metrics`: monthly aggregate indicators for the manager (portal share of ERP orders, credit blocks and decisions, triage corrections, churn contacts and later purchases), with coverage, reasons and measurement start dates.

### Modified Capabilities

- `erp-sync`: a completed round ends with a bounded step that counts new ERP orders per Recife month, within the round's deadline and the shared ERP quota.

## Impact

- **API:** one new GET route and its OpenAPI contract (`openapi.json` regenerated); the web consumes it in the second PR.
- **Database:** one additive migration (two new tables, one nullable column).
- **ERP quota:** about 2 extra listing reads per synchronization round at the current volume, never more than 5 (one round every 30 minutes in production, so at most 10 per hour); skipped near the deadline or after a 429.
- **Security:** MANAGER only (RN-08); counts, dates and reason codes only; no customer code, name, user id or e-mail in the body or in logs; the ERP key stays on the server.
- **Observability:** fixed log codes `ERP_ORDER_COUNT_ADVANCED` and `ERP_ORDER_COUNT_SKIPPED` with counts and reason codes only.
- **Documentation:** `docs/erp-sync-operations.md` (extra reads, manual recovery of an unordered listing), `docs/changes/add-monitoring-metrics.md`, and an ADR for counting ERP orders in the sync if confirmed at close.
