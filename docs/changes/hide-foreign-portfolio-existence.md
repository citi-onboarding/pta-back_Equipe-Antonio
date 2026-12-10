---
change_id: hide-foreign-portfolio-existence
date: 2026-12-10
status: in-progress
owners: [Alam Guilherme Tavares Menezes, AntonioNetoG]
tags: [security, customers, orders, rn-08]
related_adrs: [ADR-0036]
openspec_change: openspec/changes/hide-foreign-portfolio-existence/
---

# S3-33-A1 hide which customers and orders exist outside the portfolio

## Objective

Close finding A1 of the S3-33 permission matrix: a seller could tell which customer codes exist, because a customer of another portfolio answered 403 and an unknown code 404 (RN-08).

## Change made

- `GET /customers/{code}` resolves the scope and reads the customer once; outside the portfolio it throws the same `notFound()` as an unknown code. The `customerExists` read is gone.
- `POST /orders` and `POST /document-triage/{id}/order-draft` (through `draftableCustomer`) answer `notFound()` for a customer outside the current portfolio, before any model call. The `customerExists` read of the orders module is gone.
- `loadOwnOrder` and the return to draft read the customer once, before checking the creator, so both 404 paths make the same reads. A seller who cannot read the order gets 404; a seller who reads it but may not change it gets 403.

## Resulting behavior

- A customer outside the seller's portfolio (current or former) on the record, and outside the current portfolio on a new order or a document order draft: 404 with the same `type`, `title` and `detail` as an unknown code.
- Order writes (`PUT items`, `submit`, `retry`, `forward`, `back-to-draft`) by a seller who cannot read the order: the same 404 as an unknown id.
- The seller who holds the customer but did not create the order, and the creator who lost the customer, still read the order with 200 and get 403 on every write.
- ADMIN, MANAGER and FINANCE where they may not act, and a seller without a seller code: 403, as before.

## Impact

- **Breaking for clients:** the customer record, `POST /orders` and the document order draft answer 404 where they answered 403. The portal shows the same text for both on a customer record (web #64). The mobile app does not handle these answers.
- `openapi.json`: descriptions only, no schema change. No migration, no new environment variable.
- A former seller who asks for a new order gets 404, like any customer outside the current portfolio. The portal does not offer that action.

## Validations executed

| Command                                                                                              | Result                                                                                                            |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `pnpm vitest run` of `customers.service.test.ts` and `orders.service.test.ts`                        | Before the fix: 7 failed; after: 208 passed                                                                       |
| `pnpm test:integration` filtered to the A1 tests (`access-matrix`, `orders`, `document-order-draft`) | Before the fix: 6 failed (403 where 404 was expected, `[404, …]` where `[403, …]` was expected); after: 11 passed |
| `openspec validate hide-foreign-portfolio-existence --strict`                                        | `Change 'hide-foreign-portfolio-existence' is valid`                                                              |
| `pnpm openapi:generate`, `pnpm openapi:check`                                                        | 16 descriptions changed, check passed                                                                             |
| `pnpm format:check`                                                                                  | `All matched files use Prettier code style!`                                                                      |
| `pnpm verify` (includes `pnpm typecheck`)                                                            | exit 0, `Tests 2106 passed \| 1 expected fail (2107)`, OpenSpec `Totals: 36 passed, 0 failed`                     |

`test:coverage`, `build` and the full `test:integration` run in the CI.

## Related artifacts

- [Proposal](../../openspec/changes/hide-foreign-portfolio-existence/proposal.md)
- Specification deltas: [customer-lookup](../../openspec/changes/hide-foreign-portfolio-existence/specs/customer-lookup/spec.md), [order-draft](../../openspec/changes/hide-foreign-portfolio-existence/specs/order-draft/spec.md), [order-delivery](../../openspec/changes/hide-foreign-portfolio-existence/specs/order-delivery/spec.md), [credit-approval](../../openspec/changes/hide-foreign-portfolio-existence/specs/credit-approval/spec.md)
- [Tasks](../../openspec/changes/hide-foreign-portfolio-existence/tasks.md)
- Design: not applicable.
- [ADR-0036](../adr/0036-hide-foreign-portfolio-existence.md), which supersedes parts of ADR-0007 and ADR-0012.

## Usage

Not applicable: the answers change for every caller.

## Implementation notes

The unarchived changes that modify the same requirements (`preserve-former-seller-history`, `return-orders-to-draft`, `add-order-pdf-draft`, `production-database`) were aligned with the new answers, so archiving them in any order keeps the rule.
