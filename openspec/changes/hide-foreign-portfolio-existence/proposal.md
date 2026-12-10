## Why

The S3-33 permission matrix found that a SELLER could tell which customer codes exist (finding A1): the record of a customer of another portfolio answered 403 and an unknown code 404, and `POST /orders` did the same. ERP customer codes are short and easy to guess, so the different answer leaks the existence of other portfolios' customers (RN-08). The same rule must not hide an order from a seller who already reads it.

## What Changes

- **BREAKING** `GET /api/v1/customers/{code}`: a customer outside the seller's portfolio (current or former) is answered like an unknown code, 404 with the same body. A SELLER without a seller code still receives 403.
- **BREAKING** `POST /api/v1/orders` and `POST /api/v1/document-triage/{id}/order-draft`: a customer outside the current portfolio, including one the seller served before, is answered like an unknown code, 404 with the same body, before any model call.
- Order writes (`PUT /orders/{id}/items`, `submit`, `retry`, `forward`, `back-to-draft`): a SELLER who cannot read the order receives the same 404 as for an unknown id. A SELLER who reads it but may not change it (holds the customer but did not create the order, or created it and lost the customer) receives 403.
- Removes the unused "does this code exist" reads from the customers and orders repositories.
- Regenerates the OpenAPI descriptions; records the decision in ADR-0036, which supersedes the 403 rule of ADR-0007 and ADR-0012.

Non-goals: reading the portfolio history in the orders module (a former seller gets 404 for a new order, which the portal already does not offer), web or mobile changes, database migrations.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `customer-lookup`: the record of a customer outside the portfolio answers 404.
- `order-draft`: creating a draft for a customer outside the portfolio answers 404; refused changes answer 404 or 403 by read access.
- `order-delivery`: refused retries answer 404 or 403 by read access.
- `credit-approval`: refused forwards answer 404 or 403 by read access.

## Impact

- **API** — Status changes from 403 to 404 listed above; bodies of the 404 are identical to those of an unknown code or id. No schema change; OpenAPI descriptions only.
- **Security** — Closes the existence oracle on customer codes and orders (RN-08). The 403 kept for a reader of the order reveals nothing: that seller already reads the order with 200.
- **Database** — None. No migration.
- **Observability** — None.
- **Documentation** — ADR-0036, ADR-0007/0012/0017 status notes, OpenAPI, `docs/changes/hide-foreign-portfolio-existence.md`.
- **Clients** — The portal shows the same text for 403 and 404 on a customer record. An order write refused with 403 keeps its current message.
