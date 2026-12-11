---
change_id: prevent-own-order-rejection
date: 2026-12-10
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [orders, finance, authorization]
related_adrs: []
openspec_change: openspec/changes/prevent-own-order-rejection/
---

# S3-38-A2 prevent own-order rejection

## Objective

Prevent a creator who later gains FINANCE or MANAGER role from rejecting their own waiting order.

## Change made

The rejection service checks the immutable creator ID after confirming AWAITING_FINANCE and before writing the rejection. The S3-38-A2 expected-failure test now runs as two ordinary HTTP integration cases for FINANCE and MANAGER.

## Resulting behavior

- A creator promoted to FINANCE or MANAGER receives 403 when rejecting their own waiting order, with no status/history mutation or ERP call.
- A creator's order outside AWAITING_FINANCE still returns the existing 409.
- A different FINANCE or MANAGER user retains the ability to reject a waiting order.

## Impact

The API returns 403 instead of 200 for an own-order rejection; its existing Problem Details response contract accepts 403 and its generated description now names the creator restriction. No migration, dependency, logging or deployment change. Security improves through creator separation. Rollback restores the previous service guard and test marker.

## Validations executed

| Command                                                                                                                                                                                      | Observed result                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.\node_modules\.bin\vitest.cmd run --config vitest.integration.config.ts src/app/order-lifecycle.integration.test.ts -t S3-38-A2` before the production edit                                | Exit 1; both FINANCE and MANAGER expected 403 but received 200 at the assertion                                                                                     |
| Same command after the production edit                                                                                                                                                       | Exit 0; 2 passed, 7 skipped                                                                                                                                         |
| `.\node_modules\.bin\vitest.cmd run --config vitest.integration.config.ts --maxWorkers=2 src/app/order-lifecycle.integration.test.ts src/modules/orders/orders-approval.integration.test.ts` | Exit 0; 2 files, 116 passed, 3 expected fail                                                                                                                        |
| `npm exec --yes --package=pnpm@12.5.1 -- pnpm format:check`                                                                                                                                  | Exit 0; `All matched files use Prettier code style!` before this document                                                                                           |
| `npm exec --yes --package=pnpm@12.5.1 -- pnpm verify`                                                                                                                                        | Exit 0; 104 unit-test files, 2106 passed, 1 pre-existing expected fail; 3 architecture tests; strict OpenSpec 38 passed, 0 failed; OpenAPI and skills checks passed |
| `npm exec --yes --package=pnpm@12.5.1 -- pnpm test:coverage --maxWorkers=2`                                                                                                                  | Exit 0; statements 92.16%, branches 88.73%, functions 91.67%, lines 93.15%                                                                                          |
| `npm exec --yes --package=pnpm@12.5.1 -- pnpm build`                                                                                                                                         | Exit 0; typecheck and TypeScript build passed                                                                                                                       |
| `.\node_modules\.bin\openspec.cmd validate prevent-own-order-rejection --strict --no-interactive`                                                                                            | Exit 0; change is valid                                                                                                                                             |

After the OpenAPI description fix, `npm exec --yes --package=pnpm@12.5.1 -- pnpm openapi:generate` exited 0. `pnpm format:check`, `pnpm verify` and `pnpm build` were rerun and exited 0; verify included the generated OpenAPI check and all 38 strict OpenSpec items.

Full integration CI remains pending PR publication; this change does not alter database behavior. The affected application journey and approval integration files ran locally against migrated PostgreSQL.

## Related artifacts

- [Proposal](../../openspec/changes/prevent-own-order-rejection/proposal.md)
- [Credit approval delta](../../openspec/changes/prevent-own-order-rejection/specs/credit-approval/spec.md)
- [Design](../../openspec/changes/prevent-own-order-rejection/design.md)
- [Tasks](../../openspec/changes/prevent-own-order-rejection/tasks.md)
- ADR: Not applicable. The change applies the established creator separation to one existing operation; it adds no durable boundary, data contract, infrastructure or dependency.

## Usage

Not applicable: the API continues to use the existing rejection route and request body.

## Implementation notes

The guard follows the status check so an order outside the finance queue keeps its prior 409 response.
