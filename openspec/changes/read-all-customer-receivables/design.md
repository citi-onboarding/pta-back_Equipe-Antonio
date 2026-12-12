## Context

See `proposal.md`. The shared ERP client rejects a first receivables page reporting more than three total pages. Both order submission and customer refresh call it with a 15-second deadline. `readAllPages` already validates completeness, identity, page totals and duplicate title numbers.

## Goals / Non-Goals

**Goals:** Let both callers use all valid title pages within their existing deadline, preserving fail-closed behavior and atomic refresh persistence.

**Non-Goals:** Change ERP request quota, page size, deadline, credit formula, order delivery or database schema.

## Decisions

Remove the fixed page count rejection from `listCustomerReceivables` and keep `readAllPages` as the single completeness check. A higher fixed cap would fail another legitimate customer and was rejected. Both callers already pass one deadline; a fourth page that cannot finish within it fails through the safe 503 boundary. Change the order-submission unavailable detail to clear Portuguese, as requested by S3-38, and cover it in a timeout test. The existing English refresh error remains unchanged. Update the `customer-lookup` requirement in the still-active `add-customer-refresh` delta in this branch, because it does not yet exist in the consolidated spec.

## Risks / Trade-offs

- More pages may exceed the deadline → Return the existing safe 503 without a credit decision or partial refresh write.
- A huge but fast listing can use more memory → The existing page total and duplicate checks prevent silently truncated results; ERP quota policy is tracked separately in S3-42.
- The customer-refresh requirement lives only in an active change → Update that delta in this branch and merge both changes together; archive `add-customer-refresh` before applying this change to the consolidated order-submission spec.

## Migration Plan

No migration. Deploy the client change with tests; rollback restores the prior three-page limit and its 503 behavior. The two active deltas are synchronized in this branch and must be merged together.
