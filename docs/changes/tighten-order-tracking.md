---
change_id: tighten-order-tracking
date: 2026-12-03
status: in-progress
owners: [Alam Menezes, Bruno Rodrigues]
tags: [orders, security, rn-08]
related_adrs: [ADR-0017]
openspec_change: openspec/changes/archive/2026-12-03-tighten-order-tracking/
---

# Order tracking review follow-up (S2-08)

## Objective

The review of S2-08 found that an empty seller code could be used as a portfolio, and that a page of the order list and its total could come from different database states.

## Change made

- An empty seller code is refused like a missing one wherever the order service resolves it.
- The page and the count of the list run in one `RepeatableRead` transaction.
- The description of the `seller` query parameter states that it matches the code stored when the order was created, and `openapi.json` was regenerated.
- ADR-0017 records that rule and two limits of the detail among its negative consequences.

## Resulting behavior

- A SELLER with a null or empty seller code gets 403 on the order routes when the request is valid.
- Within one response, the list and `totalPages` reflect the same set of orders.

## Impact

No response shape, status code list, migration or configuration changes. Only the description of one query parameter changes in the contract. The list holds one database connection for both reads.

## Validations executed

Run on 2026-12-03 with Node 22 and pnpm 12.5.1 on `f312340`, with `VITEST_MAX_WORKERS=2`.

| Command                                                                    | Result                                    |
| -------------------------------------------------------------------------- | ----------------------------------------- |
| Focused service and repository tests, as recorded by the author of the fix | Red: 3 expected failures. Green: 5 passed |
| `prettier --check .`, `tsc --noEmit`, `eslint .`                           | passed                                    |
| Unit tests with coverage                                                   | 909 passed; lines 94.29%                  |
| Architecture tests                                                         | 3 passed                                  |
| `openspec validate --all --strict`                                         | 14 passed, 0 failed                       |
| `openapi:check` and build                                                  | passed                                    |
| Integration tests                                                          | 22 files, 409 tests passed                |

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-03-tighten-order-tracking/proposal.md)
- [Design](../../openspec/changes/archive/2026-12-03-tighten-order-tracking/design.md)
- [Spec delta: order-tracking](../../openspec/changes/archive/2026-12-03-tighten-order-tracking/specs/order-tracking/spec.md)
- [Tasks](../../openspec/changes/archive/2026-12-03-tighten-order-tracking/tasks.md)
- [S2-08 change summary](add-order-tracking.md)
- [ADR-0017](../adr/0017-order-read-visibility.md)

## Usage

Not applicable: no new consumer-facing usage.

## Implementation notes

Snapshot consistency holds for one response; later page requests can see changes made in between.
