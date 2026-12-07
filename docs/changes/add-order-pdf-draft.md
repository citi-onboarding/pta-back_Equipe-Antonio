---
change_id: add-order-pdf-draft
date: 2026-12-07
status: in-progress
owners: [Bruno Rodrigues]
tags: [ai, orders, document-triage, migration]
related_adrs: [ADR-0026]
openspec_change: openspec/changes/add-order-pdf-draft/
---

# S3-03 draft orders from triaged order PDFs

## Objective

Sellers retype every order a customer sends as a PDF. Turn a PDF that triage
classified as an order into a draft with catalog products at the ERP list prices,
listing every printed line (US-019).

## Change made

- `POST /api/v1/document-triage/{id}/order-draft` and
  `GET /api/v1/orders/{id}/import-lines`, composed in
  `src/app/create-document-order-draft.ts`.
- A second agent run, `order_extraction`, with one read-only `searchCatalog`
  tool. The triage model loop moved to `src/shared/ai/claude-tool-loop.ts`
  without behavior change, and the tool guard now has a policy per purpose.
- Pure line rules and catalog ranking in the `document-triage` module.
- Migration `20261208000000_add_order_import`: new tables `order_imports` and
  `order_import_lines` only.
- `assertCanDraft` extracted from `createDraft`, and the draft limits exported.

## Resulting behavior

- A seller gets one `DRAFT` for an own order PDF; nothing is sent to the ERP.
- Each printed line is `matched`, `needs_review` or `not_found`, with the printed
  price beside the ERP price; items use the ERP price only.
- Repeating or racing the request never creates a second draft, and a retry after
  a failure completes the same one.
- An instruction written in the PDF changes nothing and is recorded as a fixed
  step of the run.
- An inactive product is `needs_review` when the PDF prints its code, and
  `not_found` when it is only described.

## Impact

- API: two new routes; `purpose` of `/api/v1/agent-runs` gains
  `order_extraction`, so a client that validates that enum must accept it.
- Database: additive migration. The sales dashboard integration test now lists
  the new tables in its cleanup, because they reference `orders`.
- Uploads and drafts share `AI_TRIAGE_USER_LIMIT_PER_HOUR`.
- Privacy: the PDF is sent to the provider a second time; the printed lines stay
  with the order after the PDF expires. See the international transfer record.
- No new environment variable.

## Validations executed

Run on 2026-12-07 with Node 22 and Docker.

| Command                                          | Result                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------ |
| `pnpm format:check`                              | All matched files use Prettier code style                                      |
| `pnpm verify`                                    | exit 0: 72 files / 1681 tests; architecture 3 tests; specs 22 passed, 0 failed |
| `pnpm test:coverage`                             | 1681 passed; statements 93%, branches 90.11%, functions 91.5%, lines 94.15%    |
| `pnpm build`                                     | exit 0                                                                         |
| `pnpm test:integration`                          | 35 files / 901 tests passed                                                    |
| `pnpm test:container`                            | Production container smoke test passed                                         |
| `openspec validate add-order-pdf-draft --strict` | Change 'add-order-pdf-draft' is valid                                          |

No call to the real model was made. The cost and the reading quality on real
PDFs were not measured.

## Related artifacts

- [Proposal](../../openspec/changes/add-order-pdf-draft/proposal.md)
- [Specification](../../openspec/changes/add-order-pdf-draft/specs/order-pdf-draft/spec.md)
- [Design](../../openspec/changes/add-order-pdf-draft/design.md)
- [Tasks](../../openspec/changes/add-order-pdf-draft/tasks.md)
- [ADR-0026](../adr/0026-draft-orders-from-pdf-lines.md)

## Usage

With the AI triage switched on, upload an order PDF, then call the order draft
route with its id. Send `{ "customerCode": "..." }` only when triage identified no
customer.

## Implementation notes

- Open pull requests #51 and #52 touch some of the same files. After one merges,
  rebase, adopt the new `beforeModelCall` result of #51 in the shared loop, and
  regenerate `openapi.json` and the Prisma client.
- A process that dies between creating the draft and recording it leaves one
  empty draft.
