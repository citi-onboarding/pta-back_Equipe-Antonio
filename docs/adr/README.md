# Architecture Decision Records

Architecture Decision Records capture consequential technical choices that future contributors need to understand.

## When to create an ADR

Create an ADR when a decision changes a durable system boundary or data contract, introduces a significant dependency or infrastructure provider, establishes a security/privacy/compatibility invariant, or resolves a recurring disagreement whose context would otherwise be lost.

Skip it for routine implementation details, formatting choices, or a local and reversible change without a real trade-off — record that instead in `docs/changes/<change-id>.md`, with `Not applicable` and the rationale. Always make this evaluation explicit in the change summary before archiving an OpenSpec change.

## Creating an ADR

1. Copy `docs/templates/adr.md`.
2. Assign the next sequential four-digit number with a kebab-case title (e.g. `0001-authentication-strategy.md`).
3. Link the ADR to its OpenSpec change and change summary when applicable.
4. Complete every mandatory section; use `Not applicable` instead of removing one.

## Status and lifecycle

`Proposed` → `Accepted` (or `Rejected`). An accepted ADR can later become `Deprecated` or `Superseded`. Never rewrite an accepted ADR to erase history — create a new one and link both records instead.

## Index

| Number | Title                                                                                                                                                           | Status   | Superseded by  |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------- |
| 0041   | [Reserve the contract before paying for its proposal, and confirm the notice that was read](0041-reserve-the-contract-proposal-and-confirm-the-notice.md)       | Proposed | —              |
| 0040   | [Store the ERP's 429 wait on the order and enforce it on retry and return](0040-honor-erp-post-retry-after.md)                                                  | Proposed | —              |
| 0039   | [Read every valid receivables page within the ERP deadline](0039-read-all-receivables-within-deadline.md)                                                       | Proposed | —              |
| 0038   | [The review of a PDF order is stored line by line and gates the submission](0038-store-the-pdf-line-review.md)                                                  | Proposed | —              |
| 0037   | [The seller confirms the line review at submission, and it is not stored](0037-confirm-the-line-review-at-submission.md)                                        | Proposed | —              |
| 0036   | [Answer 404 to what a seller cannot read, and 403 only to what the seller reads](0036-hide-foreign-portfolio-existence.md)                                      | Accepted | —              |
| 0035   | [Forbid caching of every API response](0035-forbid-caching-of-api-responses.md)                                                                                 | Proposed | —              |
| 0034   | [Forward other documents to a role after a person confirms](0034-forward-other-documents-by-role.md)                                                            | Proposed | —              |
| 0033   | [Approval ceiling and return to draft](0033-approval-ceiling-and-return-to-draft.md)                                                                            | Proposed | —              |
| 0032   | [Count ERP orders forward in the synchronization round](0032-count-erp-orders-forward-in-the-sync.md)                                                           | Proposed | —              |
| 0031   | [Scope operational notices by role and current portfolio](0031-scope-operational-notices.md)                                                                    | Accepted | —              |
| 0030   | [Retain triage and AI costs after the PDF is purged](0030-retain-triage-history-after-pdf-purge.md)                                                             | Proposed | —              |
| 0029   | [A manual customer refresh shares the synchronization turn, with a durable per-customer limit](0029-manual-customer-refresh-shares-the-synchronization-turn.md) | Accepted | 0039 (in part) |
| 0028   | [Scope recent customer activity and overdue disclosure to current portfolios](0028-scope-recent-customer-activity-and-overdue-disclosure.md)                    | Proposed | —              |
| 0027   | [Extract contract terms provisionally and require manager confirmation](0027-contract-extraction-and-human-confirmation.md)                                     | Accepted | —              |
| 0026   | [Draft orders from PDF lines decided by the server](0026-draft-orders-from-pdf-lines.md)                                                                        | Accepted | —              |
| 0025   | [Recover abandoned AI runs before admitting work](0025-recover-abandoned-ai-runs-before-admission.md)                                                           | Proposed | —              |
| 0024   | [Provisional churn risk by days until model scores are imported](0024-provisional-churn-risk-by-days-until-model-scores.md)                                     | Proposed | —              |
| 0023   | [Attribute titles to the seller on their Recife issue date](0023-seller-at-issue-for-erp-titles.md)                                                             | Accepted | —              |
| 0022   | [Only FINANCE or MANAGER sends an order above the limit, in one recorded step](0022-financial-approval-of-credit-blocked-orders.md)                             | Accepted | —              |
| 0021   | [One portal order creates at most one ERP order](0021-erp-order-write-boundary.md)                                                                              | Accepted | —              |
| 0020   | [Private churn scores handoff to F27](0020-private-churn-scores-handoff-to-f27.md)                                                                              | Proposed | —              |
| 0019   | [Confirm prices before order handoff](0019-confirm-prices-before-order-handoff.md)                                                                              | Proposed | 0039 (in part) |
| 0018   | [Version historical decisions by generation and commit each load atomically](0018-legacy-history-generation-and-transaction.md)                                 | Accepted | —              |
| 0017   | [Orders are readable by the creator or the current portfolio, and hidden as unknown](0017-order-read-visibility.md)                                             | Accepted | —              |
| 0016   | [Audited AI runs gate model calls and tools](0016-ai-run-governance-boundary.md)                                                                                | Accepted | —              |
| 0015   | [Read triage PDFs with Claude and retain originals in Postgres](0015-claude-pdf-triage-and-retention.md)                                                        | Accepted | —              |
| 0014   | [Unreadable request bodies are client errors and are never logged](0014-unreadable-request-bodies-are-client-errors-and-never-logged.md)                        | Accepted | —              |
| 0013   | [Contract situation is computed on read; `ends_on` is the last day of validity](0013-contract-situation-computed-on-read-and-ends-on-is-last-day.md)            | Accepted | —              |
| 0012   | [Order drafts: server-owned prices, DRAFT-only edits, and shared credit rules](0012-order-draft-ownership-and-price-snapshot.md)                                | Accepted | 0036 (in part) |
| 0011   | [The API verifies the database server with the provider root certificate in the image](0011-database-server-verification.md)                                    | Accepted | —              |
| 0010   | [A maintained record of personal data sent abroad](0010-international-data-transfer-record.md)                                                                  | Accepted | —              |
| 0009   | [The portal is hosted on Vercel, not Railway](0009-portal-hosting-moves-to-vercel.md)                                                                           | Accepted | —              |
| 0008   | [Business dates on Recife's civil calendar at a fixed UTC−3](0008-recife-business-calendar.md)                                                                  | Accepted | —              |
| 0007   | [Seller portfolio and credit figures decided on every read from stored data](0007-seller-portfolio-and-credit-figures-on-read.md)                               | Accepted | 0036 (in part) |
| 0006   | [Synchronization run records: one shared table, fixed codes only](0006-synchronization-run-records.md)                                                          | Accepted | —              |
| 0005   | [Hosting on Railway and Supabase](0005-hosting-on-railway-and-supabase.md)                                                                                      | Accepted | —              |
| 0004   | [Seller assignment history: an append-only change log of customer sellers](0004-seller-assignment-history.md)                                                   | Proposed | —              |
| 0003   | [ERP integration boundaries: client retries, round coordination and scheduler credential](0003-erp-integration-boundaries.md)                                   | Proposed | —              |
| 0002   | [Sign-in throttling strategy](0002-sign-in-throttling-strategy.md)                                                                                              | Accepted | —              |
| 0001   | [Session strategy](0001-session-strategy.md)                                                                                                                    | Accepted | —              |

<!--
Add one row per ADR, newest first.
Status values: Proposed · Accepted · Rejected · Deprecated · Superseded
Leave "Superseded by" as — unless the ADR was replaced.
-->
