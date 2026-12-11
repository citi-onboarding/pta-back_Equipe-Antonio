---
change_id: s3-38-order-lifecycle-tests
date: 2026-12-10
status: in-progress
owners: [Kaio Ruan da Silva Barros]
tags: [orders, finance, integration-tests]
related_adrs: []
openspec_change: openspec/changes/s3-38-order-lifecycle-tests/
---

# S3-38 order lifecycle integration tests

## Objective

Prove the seller-to-finance order journey through HTTP login, the composed application, migrated PostgreSQL and a fake ERP, especially that repeated requests cannot create duplicate ERP orders.

## Change made

Added `src/app/order-lifecycle.integration.test.ts` with four passing lifecycle tests and four expected-failure findings. Extended `tests/support/fake-orders-erp.ts` to paginate synthetic titles and to accept optional response headers for 429 tests. No production code changed.

| Finding  | Severity | Current observation                                                                    | Desired behavior                                              | Follow-up                                           |
| -------- | -------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------- |
| S3-38-A1 | medium   | More than three title pages stops after the first page                                 | Read all 160 covered titles within the 15-second deadline     | Separate fix with `order-submission` spec update    |
| S3-38-A2 | low      | The creator, now FINANCE, can reject their own order with 200                          | 403 without mutation                                          | Separate fix against current `credit-approval` spec |
| S3-38-A3 | medium   | Manual retry 31 seconds after ERP 429 sends a new POST despite `Retry-After: 3600`     | Wait until the advertised deadline                            | Separate fix with `order-delivery` spec update      |
| S3-38-A4 | low      | Concurrent submissions above credit yield `order-submit-blocked` and `order-not-draft` | Both return equivalent credit-block type, reasons and figures | Separate fix with `order-submission` spec update    |

Each `it.fails` was first run as a plain `it` and failed at the intended assertion: A1 expected four title reads, got one; A2 expected 403, got 200; A3 expected 409, got 200; A4 expected the credit-block problem, got `order-not-draft`.

## Resulting behavior

- The test confirms a seller can create and fill a draft, get a credit block, forward to finance, and have one of two concurrent approvals send exactly one ERP POST, then read the SENT history.
- A CREDIT_BLOCKED order can return to draft, be edited and blocked again, then be forwarded and approved in a new review.
- A stale SENDING order already found in the ERP cannot return to draft and is adopted as SENT by retry without an ERP POST.
- A 429 with `Retry-After` produces SEND_ERROR without an automatic second POST. The manual retry gap is A3.

## Impact

No API, OpenAPI, schema, migration, dependency, runtime, security, or logging behavior changes. The fake ERP test fixture remains source-compatible. The new tests require Docker/Testcontainers for PostgreSQL; CI uses Node 22.23.2 while the local run used Node 26.14.0.

## Validations executed

| Command                                                                                                                                                                                                                                                  | Observed result                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm exec --yes --package=pnpm@12.5.1 -- pnpm install --frozen-lockfile`                                                                                                                                                                                 | Exit 0; 679 packages from the local store using pnpm 12.5.1                                                                                                         |
| `.\node_modules\.bin\vitest.cmd run --config vitest.integration.config.ts src/app/order-lifecycle.integration.test.ts`                                                                                                                                   | Exit 0; 4 passed, 4 expected fail (8)                                                                                                                               |
| `.\node_modules\.bin\vitest.cmd run --config vitest.integration.config.ts --maxWorkers=2 src/modules/orders/orders-send.integration.test.ts src/modules/orders/orders-approval.integration.test.ts src/modules/orders/orders-return.integration.test.ts` | Exit 0; 3 files and 168 tests passed                                                                                                                                |
| `npm exec --yes --package=pnpm@12.5.1 -- pnpm format:check`                                                                                                                                                                                              | Exit 0; `All matched files use Prettier code style!` after this document was created                                                                                |
| `npm exec --yes --package=pnpm@12.5.1 -- pnpm verify`                                                                                                                                                                                                    | Exit 0; 104 unit-test files, 2106 passed, 1 pre-existing expected fail; 3 architecture tests; strict OpenSpec 37 passed, 0 failed; OpenAPI and skills checks passed |
| `npm exec --yes --package=pnpm@12.5.1 -- pnpm test:coverage`                                                                                                                                                                                             | First run exited 1: one unrelated `document-triage-upload.test.ts` case timed out at 5000 ms under parallel load                                                    |
| `npm exec --yes --package=pnpm@12.5.1 -- pnpm test:coverage --maxWorkers=2`                                                                                                                                                                              | Exit 0; 104 files, 2106 passed, 1 pre-existing expected fail; statements 92.24%, branches 88.82%, functions 91.8%, lines 93.21%                                     |
| `npm exec --yes --package=pnpm@12.5.1 -- pnpm build`                                                                                                                                                                                                     | Exit 0; typecheck and TypeScript build passed                                                                                                                       |
| `.\node_modules\.bin\openspec.cmd validate s3-38-order-lifecycle-tests --strict --no-interactive`                                                                                                                                                        | Exit 0; `Change 's3-38-order-lifecycle-tests' is valid`                                                                                                             |

The full integration suite is reserved for CI as the task card requests one expensive gate at a time; no database behavior changed. The new test and the three existing integration files that use the modified fake ran locally with migrated PostgreSQL. The first coverage timeout was not reproduced when that test ran in isolation (1 passed), and the complete two-worker coverage run passed.

## Related artifacts

- [Proposal](../../openspec/changes/s3-38-order-lifecycle-tests/proposal.md)
- Specifications: Not applicable (`skip_specs: true`), because this branch adds tests without changing production behavior. A1, A3 and A4 require spec changes in their own fixes.
- [Design](../../openspec/changes/s3-38-order-lifecycle-tests/design.md)
- [Tasks](../../openspec/changes/s3-38-order-lifecycle-tests/tasks.md)
- ADR: Not applicable. This branch adds tests and a local fixture enhancement; it establishes no durable boundary, data contract, dependency, infrastructure choice or new invariant. Findings' behavior decisions belong to their fix changes.

## Usage

Run the integration file against migrated PostgreSQL through Testcontainers. The fake ERP is injected into `createApp` and never contacts the production ERP.

## Implementation notes

`it.fails` passes when a test fails for any reason; the four findings were individually observed as failing assertions before being marked. This branch does not claim the four desired behaviors work yet.
