## ADDED Requirements

### Requirement: Unmarking a contact

`DELETE /api/v1/churn-risk/{customerCode}/contact` SHALL let a `SELLER` (own
portfolio) or a `MANAGER` (any customer) clear the contact shown for a customer,
answering `200` with `customerCode` and `contactedAt: null`. It SHALL clear the
marks of every user, keep them stored, and answer the same when nothing was
marked. A mark recorded after the unmark SHALL be shown again.

#### Scenario: Owner marks and unmarks (T18)

- **WHEN** a seller and the manager mark an own customer of the seller and the seller unmarks it
- **THEN** the answer is `200` with `contactedAt: null`, both users list the customer with `contactedAt: null`, and both marks stay stored

#### Scenario: Unmark with nothing marked (T18)

- **WHEN** a seller unmarks an own customer that has no mark, twice
- **THEN** both answers are `200` with the same body and nothing is stored

#### Scenario: Mark after unmark (T18)

- **WHEN** a seller unmarks a customer and marks it again
- **THEN** the list shows the time of the new mark

### Requirement: Unmark is refused outside the portfolio

A `customerCode` longer than 64 characters SHALL be answered with `400`. An
unknown code and another seller's customer MUST be answered with the same `404`
body as recording a contact, and no mark SHALL be cleared. The portfolio MUST be
checked at the time of the unmark.

#### Scenario: Foreign or unknown customer (T19)

- **WHEN** seller A unmarks B's customer or an unknown code, or a seller without a code unmarks any customer, or the manager unmarks an unknown code
- **THEN** the answer is `404` with the same problem body as the mark, apart from instance and request id, and B's mark is still shown

#### Scenario: Customer moved before the unmark (T19)

- **WHEN** a customer of B moves to A before B unmarks it
- **THEN** B gets `404` and the mark is still shown

## MODIFIED Requirements

### Requirement: Recording a contact

`POST /api/v1/churn-risk/{customerCode}/contact` SHALL let a `SELLER` (own
portfolio) or a `MANAGER` (any customer) record a contact with the user and the
time, answering `201` with `customerCode` and `contactedAt`. Each call SHALL add
a mark, and the list SHALL show the latest mark by any user that was not
cleared.

#### Scenario: Seller and manager mark the same customer (T10)

- **WHEN** a seller marks an own customer and later the manager marks the same one
- **THEN** both get `201`, two marks keep the right users, the list shows the later time, and repeating never fails

### Requirement: Roles allowed on churn routes

Every churn route MUST require a session and the `SELLER` or `MANAGER` role.

#### Scenario: Other roles and anonymous callers (T08)

- **WHEN** `FINANCE` or `ADMIN` call any churn route, or the call has no session
- **THEN** the answers are `403` and `401`, and nothing is recorded or cleared
