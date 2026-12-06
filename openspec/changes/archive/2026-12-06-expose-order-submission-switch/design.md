## Context

The application composes the order delivery only with `ERP_ORDER_WRITES=on` (ADR-0021, D64), which the environment accepts only with the ERP address, key and quote secret. Without it the read use case receives no delivery, and submit, retry and the approved send answer 503. See proposal.md for the motivation.

## Goals / Non-Goals

**Goals:**

- State in the order detail whether the server delivers orders, from the dependency that already decides it.

**Non-Goals:**

- Changing submit, retry or approval, or promising that a send will succeed.

## Decisions

- **Derived from the injected delivery.** The read use case already receives the optional delivery dependencies; `submissionEnabled` is whether they are present. This is the exact condition the writes test before answering 503, so the read and the writes cannot drift, and the module reads no environment variable. Rejected: passing `ERP_ORDER_WRITES` as a separate option to the router or the use case (a second copy of the decision), and reading `process.env` in the module (breaks dependency injection).
- **Required boolean on the detail schema only.** The detail is the only body the web uses to show the controls, and the only one that uses this schema. Rejected: a new configuration route (one more call for the web, and a place where more configuration would tend to be exposed), and the field on every order body.
- **No ADR.** An additive, reversible field that exposes an existing switch; ADR-0021 stays as it is.
- **Contract compatibility:** additive. No migration.

## Risks / Trade-offs

- [`submissionEnabled: true` is not a promise that a send succeeds: ownership, status, eligibility, credit, the retry wait and the ERP still decide] → accepted; the web combines it with `isOwner` and the status, and handles the server answers.
- [A running page keeps the value of its last read after the switch changes] → accepted; the switch changes only with a restart, and a submit after that answers 503 or succeeds as before.
