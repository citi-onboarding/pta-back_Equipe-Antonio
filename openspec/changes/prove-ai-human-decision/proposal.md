## Why

RN-10 says that nothing read from a PDF is saved or sent without a person
confirming it. The contract confirmation was only proven in sequence, and two
gaps were suspected (S3-39): two simultaneous proposal requests pay for two
analyses (S3-39-A1), and a draft made from a PDF can be submitted without the
lines marked for review being reviewed (S3-39-A2).

## What Changes

- Prove by integration tests that simultaneous confirm and discard decisions
  create at most one contract, that a decided proposal stays decided, that the
  contract gets the customer the manager chose, and that a rejected PDF draft
  can be asked for again without a second order.
- Serialize proposal requests of one document, so one analysis is paid.
- **BREAKING** for consumers: `POST /api/v1/orders/{id}/submit` refuses with
  422 `order-review-required` an order with lines to review unless the body
  says `reviewConfirmed: true`. The web must send it (its own change).

Non-goals: marking single lines as reviewed, storing who reviewed, any
migration, retry and financial approval (they send content that already passed
the submission), proposing again after a discard, and the leave-page warning of
the web.

Impact: API (one optional body field, one problem type, `openapi.json`); no
migration; security (human confirmation before the ERP write); no new log
content; ADR-0041.

## Capabilities

### New Capabilities

- `contract-proposals`: one analysis per document for simultaneous requests.
  The capability still lives in the unarchived `propose-contract-from-triage`
  change.

### Modified Capabilities

- `order-submission`: the review confirmation at submission.
