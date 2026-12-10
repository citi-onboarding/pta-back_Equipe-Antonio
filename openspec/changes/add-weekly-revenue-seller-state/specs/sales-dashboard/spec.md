## ADDED Requirements

### Requirement: Weekly revenue by seller and state

The weekly revenue response SHALL also contain `bySellerAndState`, one entry for every pair of seller and state with revenue in either week, each with `seller`, `state`, `totalCents` and `previousTotalCents`, zero in the week without revenue. The entries SHALL come from the same receivables, week windows, attribution and exclusions as `bySeller` and `byState`, so the entries of one seller add up to that seller's `bySeller` entry and the entries of one state add up to that state's `byState` entry, in both weeks. The entries SHALL be ordered by `totalCents` descending, then by `seller` ascending, then by `state` ascending, by code-point order. The field SHALL follow the same access rule as the rest of the weekly revenue.

#### Scenario: The crossing adds up to the other cuts

- **WHEN** a manager requests the weekly revenue, and receivables of customers from two sellers and two states were issued in the requested and the previous week
- **THEN** `bySellerAndState` holds one entry per seller and state pair with revenue, and its entries add up to each `bySeller` and each `byState` entry in both weeks

#### Scenario: A seller present in one state only

- **WHEN** a seller's customers are all in one state, while another seller has customers in two states
- **THEN** the first seller has one entry in `bySellerAndState`, and the second seller has two

#### Scenario: A pair with revenue only in the previous week

- **WHEN** a seller and state pair has receivables issued only in the previous week
- **THEN** its entry has `totalCents` 0 and the previous week's sum in `previousTotalCents`

#### Scenario: Crossing ordering

- **WHEN** the entries have different `totalCents`, and some have the same `totalCents`
- **THEN** entries come in `totalCents` descending order, and the tied entries come by `seller` ascending and then by `state` ascending

#### Scenario: Week without receivables

- **WHEN** no receivable was issued in the requested week or in its previous week
- **THEN** `bySellerAndState` is an empty list

#### Scenario: Roles that may not read revenue

- **WHEN** a signed-in `SELLER` or `ADMIN` user requests the weekly revenue
- **THEN** the server refuses the request and the response carries no `bySellerAndState`
