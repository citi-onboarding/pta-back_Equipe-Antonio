## Why

A seller or manager who marks a churn-risk customer as contacted by mistake cannot undo it. The portal keeps the undo only in the browser, so the list on other devices and for other users still shows the customer as contacted.

## What Changes

- Add `DELETE /api/v1/churn-risk/{customerCode}/contact`, which clears the contact shown for a customer. It answers `200` with `customerCode` and `contactedAt: null`, also when nothing was marked.
- The same roles and the same portfolio rule as recording a contact: a `SELLER` only the own portfolio, a `MANAGER` any customer, the same `404` for another portfolio and an unknown code, checked at the time of the unmark.
- Stored marks are kept as history; the list ignores cleared marks. A later mark shows again.
- Out of scope: a risk cycle that resets marks on its own, any change to recording a contact, and any change to the monitoring metrics.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `churn-risk-list`: Unmark a contact, and show only marks that were not cleared.

## Impact

- API: one new operation in `openapi.json`; the existing operations do not change.
- Database: an additive migration adds two nullable columns to `churn_contacts` (who cleared the mark and when). No row is deleted or rewritten by the migration.
- Security: the unmark reuses the role check and the portfolio check of the mark, in one statement, and answers foreign and unknown customers alike.
- Observability: no new log fields; failures keep the generic `500` without customer data.
- Documentation: `docs/changes/add-churn-contact-unmark.md` before the change is archived.
