---
change_id: align-concurrent-credit-blocks
date: 2026-12-11
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [orders, credit, concurrency]
related_adrs: []
openspec_change: openspec/changes/align-concurrent-credit-blocks/
---

# S3-38-A4 same answer for concurrent credit blocks

## Objective

Two simultaneous submissions above the credit limit answered differently: one got the credit block, the other `order-not-draft`. Both now get the same block.

## Change made

`commitSubmission` no longer refuses at once an order it finds CREDIT_BLOCKED. Under the same row lock it repeats the ownership, portfolio, product and price checks, requires the stored lines and total to equal what this request priced, and runs the same credit decision. Only a limit-only block is returned. The path writes nothing.

## Resulting behavior

- A double click above the limit: two `order-submit-blocked` 409 with the same figures for the same ERP data, one history entry, no ERP order.
- A different decision or other content on the booked order, or any state other than CREDIT_BLOCKED, SENDING or DRAFT: `order-not-draft`. SENDING keeps `order-being-sent` and a draft changed meanwhile keeps `order-submission-stale`.
- A seller who lost the customer meanwhile: 403 without figures.
- A submission started after the order is already CREDIT_BLOCKED still answers `order-not-draft`.

## Impact

Same route and problem types. No database change, no new log, no change to the ERP calls.

## Validations executed

- Integration: `order-lifecycle`, `orders` and `orders-send`, 187 passed and the expected failures of A1 to A3.
- Mutation checks: the guard tests fail when the content comparison, the decision filter the not-draft exit or the comparison with the priced lines and total is removed.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test:coverage --maxWorkers=2` (2106 passed, 1 expected fail), `pnpm test:architecture`, `pnpm spec:validate`, `pnpm openapi:check`, `pnpm skills:check`, `pnpm build`: passed.

## Related artifacts

- `openspec/changes/align-concurrent-credit-blocks/` (proposal, design, tasks, `order-submission` delta).

## Usage

Not applicable.

## Implementation notes

A customer missing in the ERP is answered before the transaction, so such a request keeps its own `CUSTOMER_NOT_FOUND` block.
