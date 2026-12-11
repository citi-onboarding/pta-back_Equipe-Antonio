## MODIFIED Requirements

### Requirement: Reasoned blocks and audited handoff

The API SHALL return a distinct blocked 409 with all applicable reasons selected from `CREDIT_LIMIT`, `OVERDUE_RECEIVABLES`, `CUSTOMER_INACTIVE` and `CUSTOMER_BLOCKED`, plus `credit` with `availableCents`, `totalCents` and `exceedsCents`; a customer missing in the ERP returns only `CUSTOMER_NOT_FOUND` with `credit: null`. Excess equals the greater of zero and total minus available credit. Only a block whose single reason is `CREDIT_LIMIT` SHALL transition to CREDIT_BLOCKED. Any other set of reasons, with or without `CREDIT_LIMIT`, SHALL retain DRAFT and record nothing. A block that records nothing SHALL be returned before a price preview; a price preview SHALL be returned before a CREDIT_BLOCKED transition. Status notes never carry credit figures: system transitions store no note. Eligible submissions SHALL transition to SENDING, deliver the committed snapshot under the order-delivery rules and answer with the final outcome: 200 `{ "status": "SENT", "erpOrderNumber": n, "valuesChanged": b }`, 422 `order-refused-by-erp` or 503 `order-send-failed`. Each transition SHALL be atomic with any repricing and an audit entry that records the previous and new state, actor and time.

#### Scenario: Check the exact credit boundary and retain all reasons

- **WHEN** an otherwise eligible seller submits against 2,500,000 cents of available credit
- **THEN** 2,500,000 cents passes and 2,500,001 cents produces CREDIT_LIMIT with one cent of excess
- **AND** an inactive or blocked customer or an overdue receivable blocks even with sufficient credit
- **AND** combining any of these reasons with CREDIT_LIMIT keeps DRAFT, records nothing and returns all the reasons, so every CREDIT_BLOCKED order is a limit-only block
- **AND** the CREDIT_BLOCKED history entry has a null note

#### Scenario: Block before asking for price consent

- **WHEN** an inactive customer's draft has a changed price
- **THEN** the API returns the blocked 409 directly, without a price preview or quote header, after one round of ERP reads

#### Scenario: Save before handoff and refuse conflicting transitions

- **WHEN** a qualified draft is submitted with stable or acknowledged prices
- **THEN** the committed SENDING order and one new audit entry exist before the single handoff, which uses the exact persisted items and total
- **AND** a failed history write rolls back the state, price and total changes
- **AND** overlapping submissions cannot both hand off, and changes to the reviewed draft, active prices or portfolio cannot authorize an obsolete snapshot

#### Scenario: Tell a stale snapshot apart from an order that left DRAFT

- **WHEN** a draft or its pricing changes during the live ERP checks while the order stays in DRAFT
- **THEN** the API returns an `order-submission-stale` 409 and leaves the resulting draft available for a new submission and any required price preview
- **AND** this response leaves history unchanged, calls no sender and starts no additional ERP reads
- **AND** when the order is already SENDING, including when another submission won the race, the API returns the `order-being-sent` 409
- **AND** when the order left DRAFT for any other state, the API returns the existing `order-not-draft` 409, except the concurrent credit block below
- **AND** the check also applies before returning a price preview or an eligibility block without a transition

#### Scenario: Answer a concurrent duplicate of a credit block alike

- **WHEN** two submissions read the same DRAFT above the credit limit and one of them records CREDIT_BLOCKED while the other is still checking the ERP
- **THEN** both receive the blocked 409 with reasons `["CREDIT_LIMIT"]` and, for the same ERP data, the same `availableCents`, `totalCents` and `exceedsCents`
- **AND** there is one CREDIT_BLOCKED history entry and no order is sent
- **AND** the later one writes nothing and answers `order-not-draft` instead when its own decision is not that limit-only block (enough credit, another reason decided in the transaction or a price preview; a customer missing in the ERP is answered before it, as today), when the stored lines, prices or active products differ from what it reviewed, or when the order left DRAFT for any state other than CREDIT_BLOCKED or SENDING (a return to DRAFT or a SENDING order keep the answers of the scenario above)
- **AND** a seller who lost the customer in the meantime receives 403 without credit figures

#### Scenario: Distinguish an unavailable sender from a post-commit failure

- **WHEN** the sender is unavailable before the transition
- **THEN** the API returns 503 and preserves DRAFT
- **AND** a delivery failure after commit stores SEND_ERROR with a SENDING to SEND_ERROR history entry by the submitting user and a null note, returns the 503 `order-send-failed` problem and posts no second order in that request
- **AND** the history entry is written only if the update changed the order, so a sender that changed the status before failing leaves no false entry
- **AND** if SEND_ERROR cannot be stored, the failure is logged and the order stays SENDING until a retry takes it over
