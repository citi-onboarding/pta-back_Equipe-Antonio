---
change_id: read-all-customer-receivables
date: 2026-12-10
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [orders, customers, erp, credit]
related_adrs: [ADR-0037]
openspec_change: openspec/changes/read-all-customer-receivables/
---

# Read all customer receivables within the ERP deadline

## Objective

Resolve S3-38-A1 so a customer with more than 150 covered titles can submit an order and refresh their record when the complete ERP listing fits within 15 seconds.

## Change made

- Removed the fixed three-page rejection from the shared receivables client. The existing page integrity checks and shared deadline remain.
- Updated the active `add-customer-refresh` delta, whose requirement is not yet consolidated, to describe four-page success. Both changes must merge together.
- Changed the order submission's unavailable detail to clear Portuguese for a failed read, including a deadline failure.
- Replaced the obsolete three-page rejection tests with four-page client, submission and refresh tests.

## Resulting behavior

- Submission reads all 160 valid covered titles across four pages before deciding credit and posting once to the ERP.
- Manual refresh stores all 160 titles after five logical reads, including the customer detail.
- An invalid or late page returns a safe 503 without a partial credit decision or refresh write. Order submission's 503 detail is in Portuguese.

## Impact

The API can perform more ERP reads per submission and refresh, limited by one 15-second deadline. There is no schema or deployment change. A fixed English order submission detail changes to Portuguese. The ERP quota impact is tracked separately in S3-42.

## Validations executed

| Command                                                                                                                                                    | Result                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `vitest run src/shared/erp/erp-client.test.ts`                                                                                                             | 110 passed                                |
| `vitest run --config vitest.integration.config.ts src/app/order-lifecycle.integration.test.ts src/app/customer-refresh.integration.test.ts --maxWorkers=2` | 55 passed, 3 expected failures from A2-A4 |
| `openspec validate read-all-customer-receivables --strict --no-interactive`                                                                                | valid                                     |
| `openspec validate add-customer-refresh --strict --no-interactive`                                                                                         | valid                                     |

`pnpm format:check`, `pnpm verify`, `pnpm test:coverage --maxWorkers=2`, and `pnpm build` passed. Verify included 2,108 unit tests and 38 strict OpenSpec items. Coverage was 92.23% statements, 88.81% branches, 91.8% functions and 93.2% lines. Full integration remains a CI gate; the two affected application suites ran locally with migrated PostgreSQL and the fake ERP.

After the Portão 2 coverage review, a five-page ERP client test and a fourth-page credit boundary integration test were added. Both full affected suites, formatting, verify and coverage passed again. One transient Vitest `spawn EPERM` interrupted the first verify retry; the immediate repeat passed all gates.

## Related artifacts

- [Proposal](../../openspec/changes/read-all-customer-receivables/proposal.md), [order-submission delta](../../openspec/changes/read-all-customer-receivables/specs/order-submission/spec.md), [design](../../openspec/changes/read-all-customer-receivables/design.md), [tasks](../../openspec/changes/read-all-customer-receivables/tasks.md)
- [Customer-refresh delta](../../openspec/changes/add-customer-refresh/specs/customer-lookup/spec.md)
- [ADR-0037](../adr/0037-read-all-receivables-within-deadline.md)

## Usage

Submit a DRAFT order or call `POST /api/v1/customers/{code}/refresh` for a customer with more than 150 covered titles. The complete ERP listing must fit within 15 seconds.

## Implementation notes

`add-customer-refresh` still owns the customer-lookup requirement. Merge its updated delta with this change and archive it before applying this order-submission delta to the consolidated specs. Do not archive either change from this branch.
