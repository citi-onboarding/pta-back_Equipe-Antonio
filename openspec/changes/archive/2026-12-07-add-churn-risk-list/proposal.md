## Why

The manager cannot see which customers may stop buying, and a seller cannot see
the ones in their own portfolio in time to call them (US-016, US-027, US-028).
The portal has only a "Clientes em risco" title and the app shows sample data;
three screens (S3-05, S3-08 and the seller view) wait for this API.

## What Changes

- Store the model's churn scores and the "contact made" marks.
- Import `churn-scores.csv`, exactly as `analysis/churn/score.py` writes it,
  replacing the previous import as a whole.
- Serve the list of customers at high or medium risk: every customer to a
  `MANAGER`, only the own portfolio to a `SELLER`, filtered by seller, segment
  and band.
- While no model score exists, classify customers on read by days since the last
  issued title (60 to 89 is high, 30 to 59 is medium, 90 or more is a lost
  customer and stays out).
- Let a `SELLER` (own portfolio) and a `MANAGER` (any customer) record that a
  contact was made.

In scope: the two routes, the two tables, the import command, the OpenAPI
contract, an ADR for the provisional score and the privacy inventory row.

Out of scope: the model and its retraining, any Python under `analysis/`, the
screens (S3-05, S3-08, seller home), notices (S3-09), the churn badge in
customer search, weekly scheduling or HTTP upload of scores, undoing or
annotating a contact mark, former-seller access to this list, and a production
import.

## Capabilities

### New Capabilities

- `churn-risk-list`: which customers are at churn risk, who may read the list
  and record a contact, and how model scores enter the portal.

### Modified Capabilities

None. `sales-dashboard` only shares its billed-receivables query; its behavior
does not change. The in-flight `customer-churn-risk` capability (the offline
model) is not touched.

## Impact

- **Business:** the manager and sellers can act before a customer is lost.
- **API:** new `GET /api/v1/churn-risk` and
  `POST /api/v1/churn-risk/{customerCode}/contact`. Additive. The contract
  differs from the task text in three points consumers need: items carry
  `segment` (also a filter), a `MANAGER` may post the contact, and
  `lastPurchaseOn` may be `null`.
- **Database:** one additive migration with two `CREATE TABLE` statements.
- **Security:** portfolio isolation (RN-08) is enforced inside the database
  query of both routes; `FINANCE` and `ADMIN` get `403`. No new secret and no
  new dependency.
- **Observability:** database and import failures report no customer data.
- **Documentation:** new ADR, `docs/privacy/international-data-transfer.md`
  (which employee contacted a customer and when is a new stored category,
  ADR-0010) and a change summary.
