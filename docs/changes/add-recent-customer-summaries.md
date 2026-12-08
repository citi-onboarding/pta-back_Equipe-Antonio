---
change_id: add-recent-customer-summaries
date: 2026-12-08
status: in-progress
owners: [Bruno Rodrigues]
tags: [customer-lookup, authorization, credit]
related_adrs: [ADR-0028]
openspec_change: openspec/changes/archive/2026-12-08-add-recent-customer-summaries/
---

# S3-14 · Recent customers and overdue summaries

## Objective

Give users an activity-ranked customer list before their first search and surface overdue receivables in customer summaries within the caller's credit visibility.

## Change made

Added a recent-list query that ranks stored billed titles and non-draft portal orders by customer on the Recife calendar. Search and recent customers share one snapshot-based list flow. The overdue lookup reads due dates only for customers selected for the result and uses the same predicate as the customer record. The portfolio restrictions for recent customers and unpaid due dates run in PostgreSQL. The response schemas generate the OpenAPI contract.

## Resulting behavior

- `GET /api/v1/customers/recent` returns up to five customers by latest qualifying day, with ties broken by ascending customer code. Customers without qualifying activity are omitted.
- Sellers see only the current portfolio in recent customers. Managers and finance can see all portfolios. A seller without a seller code receives an empty list. Missing or invalid sessions receive 401 and administrators receive 403.
- Recent and search summaries include `hasOverdue`. An unpaid local ERP receivable due strictly before today in Recife sets the flag for an authorized caller. For a former seller, `false` means the credit information was withheld.
- A storage error returns generic 500 Problem Details. Error instances for customer lists omit the query string so they do not repeat company names or CNPJ values entered as search terms.

## Impact

- The portal can start using the recent route and flag after the backend deploys. Existing clients with exact decoders need to accept the new summary field. Search matching, ordering, input rules and cap retain their existing behavior. The customer record schema retains its existing fields.
- Both lists read local data. No migration, index, ERP call, or runtime delivery change is required. If the portal already uses the route, roll it back before reverting the API.
- An ADR is warranted because current portfolio access and credit disclosure are durable privacy invariants shared with the portal. It also records the billing and calendar rules that determine what activity is shown.

## Validations executed

Node 22.23.5, pnpm 12.5.1 and `VITEST_MAX_WORKERS=2`. Every command below exited with status 0.

| Command                          | Observed result                                                                                                                                                                         |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile` | `Lockfile is up to date, resolution step is skipped`.                                                                                                                                   |
| `pnpm db:generate`               | `Generated Prisma Client (7.10.1)`.                                                                                                                                                     |
| `pnpm format:check`              | `All matched files use Prettier code style!`                                                                                                                                            |
| `pnpm verify`                    | 1,707 tests passed in 75 files, three architecture tests passed, and strict OpenSpec reported 24 passed and zero failed. Typecheck, lint, OpenAPI and skill checks exited successfully. |
| `pnpm test:coverage`             | 1,707 tests passed. Coverage reported 92.69% statements, 89.94% branches, 91.59% functions and 93.92% lines.                                                                            |
| `pnpm test:integration`          | `Test Files 36 passed (36)` and `Tests 921 passed (921)`.                                                                                                                               |
| `pnpm build`                     | `pnpm typecheck && tsc -p tsconfig.build.json` completed successfully.                                                                                                                  |

The focused Refactor runs passed 159 unit and contract tests and 86 PostgreSQL integration tests. The container smoke test was not applicable because image delivery was unchanged.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-08-add-recent-customer-summaries/proposal.md)
- [Customer lookup delta](../../openspec/changes/archive/2026-12-08-add-recent-customer-summaries/specs/customer-lookup/spec.md)
- [Design](../../openspec/changes/archive/2026-12-08-add-recent-customer-summaries/design.md)
- [Tasks](../../openspec/changes/archive/2026-12-08-add-recent-customer-summaries/tasks.md)
- [ADR-0028](../adr/0028-scope-recent-customer-activity-and-overdue-disclosure.md)

## Usage

Call `GET /api/v1/customers/recent` with the same bearer session used for customer search. The response contains a `customers` array, and no query parameters are required.

## Implementation notes

The integration test for post-cutoff spreadsheet titles temporarily relaxes the cutoff constraint in a disposable PostgreSQL instance. It restores the constraint after asserting the query's cutoff, which provides coverage independently of the database constraint.
