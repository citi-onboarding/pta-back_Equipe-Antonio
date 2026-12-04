---
change_id: validate-order-submission
date: 2026-12-01
status: in-progress
owners: [Alam Guilherme Tavares Menezes]
tags: [orders, credit, erp, security]
openspec_change: openspec/changes/validate-order-submission/
related_adrs: [ADR-0019, ADR-0012]
---

# S2-04 order submission checks

## Objective

Ensure that an order reaches the sender only after the portal checks the
seller, current ERP credit and eligibility, and the seller's acknowledgement
of the current price quote when prices changed.

## Change made

- Extended the shared ERP client with customer detail and the filtered
  receivables of the customer, read with `tamanho=50` in up to 3 pages that
  must prove complete together. Every read uses the established retry policy
  and all share one 15-second deadline.
- Added a seller-only submit route and an opaque quote bound to the seller,
  draft revision, items and displayed total.
- Added an atomic order transition with the accepted prices and audit entry.
  The credit decision runs inside that transaction, after the customer row is
  locked and the orders in transit are summed. The submit service waits for the
  injected sender to acknowledge the committed SENDING order.
- Added a per-user limit of 10 submissions per minute and warning logs for ERP
  and sender failures.

## Resulting behavior

- A seller can submit an owned draft in the current portfolio. The service
  checks the live ERP portfolio as well.
- The ERP customer limit less covered unpaid titles and less the orders in
  transit determines available credit in cents. An order in transit is another
  order of the customer in SENDING, SENT, APPROVED or SEND_ERROR whose ERP
  order number no title read carries. Two submissions of the same customer run
  one after the other. A title is overdue when it is unpaid and due before
  today in Recife. Inactive and blocked customers and orders with overdue
  titles are refused. A customer the ERP no longer has is refused with
  `CUSTOMER_NOT_FOUND` and a null credit.
- The route returns a 409 price preview and quote header when acknowledgement
  is needed. Matching confirmation triggers new ERP and price checks.
- Only a block whose single reason is the credit limit records
  CREDIT_BLOCKED, with no note. Any other set of reasons leaves the order in
  DRAFT and is returned before a price preview.
- The transaction rechecks the draft, portfolio and active product pricing
  before it commits. A failed history write rolls back the order update. If
  the prices or snapshot changed while the order remains in DRAFT, the route
  returns `order-submission-stale` so the seller can submit the current draft.
- Missing dependencies or unreliable ERP data return 503 before a transition.
  Title pages with repeated identifiers, inconsistent metadata or more than 3
  pages are considered unreliable. A sender failure after the commit stores
  SEND_ERROR and returns the 503 `order-send-failed`; if even that write fails,
  the order stays SENDING for the sender's recovery flow.

## Impact

- API clients can submit at `POST /api/v1/orders/{id}/submit`. The response
  distinguishes blocked, price change, stale draft and non-DRAFT conflicts.
  OpenAPI describes malformed, oversized and unsupported JSON bodies.
- Browser clients on an allowed origin can read `Order-Price-Quote` and return
  it with their confirmation.
- S2-05 supplies the sender adapter and receives the order already in
  SENDING. S2-06 consumes the submit and quote contract, including the 429,
  the `order-send-failed` 503 and the `CUSTOMER_NOT_FOUND` block with a null
  credit. Every CREDIT_BLOCKED order is a limit-only block for S2-07; status
  notes never carry credit figures.
- The database uses the S2-02 order states and history tables. No migration is
  required.

## Validations executed

Local gates ran on the provisional S2-02 base `df80dba`, using Node.js
22.23.5 and Corepack pnpm 12.5.1.

| Command                 | Result                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`     | All matched files use Prettier code style.                                                                                      |
| `pnpm verify`           | 638 unit tests, 3 architecture tests and 10 strict OpenSpec items passed. Types, lint, OpenAPI and agent skill checks exited 0. |
| `pnpm test:coverage`    | Statements 96.87%, branches 94.52%, functions 96.50%, lines 97.77%.                                                             |
| `pnpm build`            | Typecheck and production TypeScript build exited 0.                                                                             |
| `pnpm test:integration` | 276 tests passed across 15 files with PostgreSQL 17.                                                                            |

The initial parallel verification timed out in two authentication cases and
reported an extra verification in a third. The unchanged authentication
suite passed all 10 cases in isolation. The complete gates above passed on
retry with `VITEST_MAX_WORKERS=1`.

The container delivery gate is not applicable because the image, migrations,
health checks and delivery configuration are unchanged. The gates must be
repeated against the integrated S2-02 base.

## Related artifacts

- [OpenSpec proposal](../../openspec/changes/validate-order-submission/proposal.md)
- [Submission specification](../../openspec/changes/validate-order-submission/specs/order-submission/spec.md)
- [Design](../../openspec/changes/validate-order-submission/design.md)
- [Implementation tasks](../../openspec/changes/validate-order-submission/tasks.md)
- [TDD evidence](../../openspec/changes/validate-order-submission/tdd-evidence.md)
- [ADR-0019 — Confirm prices before order handoff](../adr/0019-confirm-prices-before-order-handoff.md)
- [ADR-0012 — order draft ownership and price snapshot](../adr/0012-order-draft-ownership-and-price-snapshot.md)

## Usage

Use a SELLER session to submit the draft. When the API returns a price
preview, show the prices and total. On explicit seller confirmation, submit
again with `{ "confirmPrices": true }` and the returned `Order-Price-Quote`.

Configure `ERP_API_URL`, `ERP_API_KEY` and a dedicated
`ORDER_PRICE_QUOTE_SECRET` of at least 32 characters on the server. All
instances must use the same signing secret. Supply the S2-05 adapter through
`createApp` to enable handoff.

## Implementation notes

The sender identifies a frozen order by order UUID and receives the initiating
user UUID. An adapter must recognize that the order is already SENDING.

ADR-0019 records the transfer of submit-time repricing and seller consent to
S2-04, along with the quote and audit contracts shared with dependent tasks.
