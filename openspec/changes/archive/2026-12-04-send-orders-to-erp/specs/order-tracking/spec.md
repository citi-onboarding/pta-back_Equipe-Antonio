## MODIFIED Requirements

### Requirement: Read one order with its history

`GET /api/v1/orders/{id}` SHALL answer the order (`id`, `status`, `customer`, `items`, `totalCents`, `credit`) plus `erpOrderNumber` (the ERP number once the order is SENT, otherwise null) and `history`. Items SHALL be as defined for a draft. `history` SHALL list every status change with `fromStatus` (null for the first), `toStatus`, `changedBy` with exactly `name` and `role`, `changedAt` (ISO 8601 UTC) and `note` (as stored, or null), ordered by date and time ascending and then by the stored entry id. `name` SHALL be the seller code of the user who made the change, or null when that user has none; no e-mail SHALL appear. `credit` SHALL be the customer's current credit position, and SHALL be null when the reader is a SELLER and the customer is outside the seller's current portfolio. An order that does not exist or that the reader may not see SHALL be 404 with the same problem; an `id` that is not a UUID SHALL be 400.

#### Scenario: Detail with history

- **GIVEN** an order with a first entry by the seller and two later entries with the same date and time, one by a FINANCE user with a note
- **WHEN** it is read
- **THEN** the history is in order, the first `fromStatus` is null, the names are "Patrícia Lins" with role SELLER and null with role FINANCE, notes are verbatim or null, the items are ordered by product code with subtotals, and the body holds no e-mail

#### Scenario: Manager and finance see the credit position

- **GIVEN** a customer with limit 2,000,000 and 500,000 open
- **WHEN** a MANAGER or FINANCE user reads a seller's order totalling 1,500,001
- **THEN** the answer is 200 with `availableCents` 1,500,000 and `exceedsCents` 1

#### Scenario: Detail of a sent order shows the ERP number

- **WHEN** a DRAFT order is read, and then read again after the ERP accepted it as number 70001
- **THEN** `erpOrderNumber` is null in the first answer and 70001 in the second
