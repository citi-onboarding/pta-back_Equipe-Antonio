# Change Documentation

This directory holds the living documentation for each shipped feature or
change in this project.

Each file describes the current state of a change — not a changelog of what
happened over time, but a snapshot of what exists and how it works, kept up
to date as the change evolves.

## How to create a new change doc

1. Copy `docs/templates/change.md` into this directory.
2. Rename it to match the OpenSpec `change-id` for this change (same
   identifier used in `openspec/changes/`).
3. Fill in the front matter and all required sections (`Objective`,
   `Change made`, `Resulting behavior`, `Impact`, `Validations executed`,
   `Related artifacts`). `Usage` and `Implementation notes` are optional.
4. The doc is created or updated within the same branch/PR as the change
   itself, finalized during Consolidation — after tests pass and
   `openspec validate --strict` succeeds — not written after the fact in a
   separate PR.
5. If this change also produced an architectural decision that meets the ADR
   trigger criteria (see `docs/adr/README.md`), open a corresponding
   `docs/adr/NNNN-*.md` and reference it via `related_adrs` in this doc's
   front matter. Most changes won't need one — that's expected, not a gap.
6. Open a Pull Request for team review.
7. After merge, update the table below.

## Index

| Change ID                         | Title                                                                                                       | Status      | Related ADRs                                                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------- |
| guard-contract-proposals          | [IA-04 Safeguards of the contract proposal](guard-contract-proposals.md)                                    | in-progress | [ADR-0043](../adr/0043-reserve-the-contract-proposal-and-confirm-the-notice.md)                                       |
| review-pdf-order-lines            | [IA-04 Recorded review of PDF order lines](review-pdf-order-lines.md)                                       | in-progress | [ADR-0042](../adr/0042-store-the-pdf-line-review.md)                                                                  |
| add-churn-contact-unmark          | [Unmark a churn contact](add-churn-contact-unmark.md)                                                       | in-progress | Not applicable                                                                                                        |
| prove-ai-human-decision           | [S3-39 AI proposes and a person decides](prove-ai-human-decision.md)                                        | in-progress | [ADR-0041](../adr/0041-confirm-the-line-review-at-submission.md)                                                      |
| respect-erp-post-retry-after      | [S3-38-A3 honor the ERP POST wait on manual actions](respect-erp-post-retry-after.md)                       | in-progress | [ADR-0040](../adr/0040-honor-erp-post-retry-after.md)                                                                 |
| align-concurrent-credit-blocks    | [S3-38-A4 same answer for concurrent credit blocks](align-concurrent-credit-blocks.md)                      | in-progress | Not applicable                                                                                                        |
| prevent-own-order-rejection       | [S3-38-A2 prevent own-order rejection](prevent-own-order-rejection.md)                                      | in-progress | Not applicable                                                                                                        |
| s3-38-order-lifecycle-tests       | [S3-38 order lifecycle integration tests](s3-38-order-lifecycle-tests.md)                                   | in-progress | Not applicable                                                                                                        |
| hide-foreign-portfolio-existence  | [S3-33-A1 hide which customers and orders exist outside the portfolio](hide-foreign-portfolio-existence.md) | in-progress | [ADR-0036](../adr/0036-hide-foreign-portfolio-existence.md)                                                           |
| revoke-user-sessions              | [S3-34-A3 revoke every session of a user](revoke-user-sessions.md)                                          | in-progress | Not applicable                                                                                                        |
| forbid-api-response-caching       | [S3-34-A2 forbid caching of API responses](forbid-api-response-caching.md)                                  | in-progress | [ADR-0035](../adr/0035-forbid-caching-of-api-responses.md)                                                            |
| prove-session-lifecycle           | [S3-34 proof of sign-in, throttling and session lifetime](prove-session-lifecycle.md)                       | in-progress | Not applicable                                                                                                        |
| look-up-document-cnpj             | [S3-35 look up the document CNPJ and warn when it matches no customer](look-up-document-cnpj.md)            | in-progress | [ADR-0015](../adr/0015-claude-pdf-triage-and-retention.md)                                                            |
| prove-hostile-pdf-triage          | [S3-35 hostile PDFs and hidden instructions](prove-hostile-pdf-triage.md)                                   | in-progress | —                                                                                                                     |
| add-customer-refresh              | [S3-13 refresh one customer from the ERP on demand](add-customer-refresh.md)                                | in-progress | [ADR-0029](../adr/0029-manual-customer-refresh-shares-the-synchronization-turn.md)                                    |
| add-weekly-revenue-seller-state   | [S2-27 weekly revenue crossed by seller and state](add-weekly-revenue-seller-state.md)                      | in-progress | —                                                                                                                     |
| add-document-forwarding           | [S3-18 forward an other document to finance or the manager](add-document-forwarding.md)                     | in-progress | [ADR-0034](../adr/0034-forward-other-documents-by-role.md)                                                            |
| add-monitoring-metrics            | [S3-19 monthly monitoring metrics for the manager](add-monitoring-metrics.md)                               | in-progress | [ADR-0032](../adr/0032-count-erp-orders-forward-in-the-sync.md)                                                       |
| add-user-list                     | [S3-20 administrator user list](add-user-list.md)                                                           | in-progress | —                                                                                                                     |
| return-orders-to-draft            | [S3-12 return blocked orders to draft and 20% approval ceiling](return-orders-to-draft.md)                  | in-progress | [ADR-0033](../adr/0033-approval-ceiling-and-return-to-draft.md)                                                       |
| add-contract-and-finance-notices  | [S3-09 contract and finance notices](add-contract-and-finance-notices.md)                                   | in-progress | [ADR-0031](../adr/0031-scope-operational-notices.md)                                                                  |
| purge-expired-triage-files        | [S3-15 purge expired triage PDF files](purge-expired-triage-files.md)                                       | in-progress | [ADR-0030](../adr/0030-retain-triage-history-after-pdf-purge.md)                                                      |
| add-recent-customer-summaries     | [S3-14 recent customers and overdue summaries](add-recent-customer-summaries.md)                            | in-progress | [ADR-0028](../adr/0028-scope-recent-customer-activity-and-overdue-disclosure.md)                                      |
| propose-contract-from-triage      | [S3-04 proposed contract with manager confirmation](propose-contract-from-triage.md)                        | in-progress | [ADR-0027](../adr/0027-contract-extraction-and-human-confirmation.md)                                                 |
| add-order-pdf-draft               | [S3-03 draft orders from triaged order PDFs](add-order-pdf-draft.md)                                        | in-progress | [ADR-0026](../adr/0026-draft-orders-from-pdf-lines.md)                                                                |
| harden-document-triage            | [S3-02 production-ready document triage](harden-document-triage.md)                                         | in-progress | [ADR-0025](../adr/0025-recover-abandoned-ai-runs-before-admission.md)                                                 |
| add-churn-risk-list               | [S3-01 churn risk list stored and served by role](add-churn-risk-list.md)                                   | in-progress | [ADR-0024](../adr/0024-provisional-churn-risk-by-days-until-model-scores.md)                                          |
| preserve-former-seller-history    | [S2-21 former-seller access and revenue by the seller at issue](preserve-former-seller-history.md)          | in-progress | [ADR-0023](../adr/0023-seller-at-issue-for-erp-titles.md)                                                             |
| add-monthly-revenue               | [S2-28 monthly revenue since January 2025](add-monthly-revenue.md)                                          | done        | —                                                                                                                     |
| expose-order-submission-switch    | [S2-06 order submission switch in the order detail](expose-order-submission-switch.md)                      | done        | [ADR-0021](../adr/0021-erp-order-write-boundary.md)                                                                   |
| include-history-in-weekly-revenue | [S2-22 spreadsheet history in the weekly revenue](include-history-in-weekly-revenue.md)                     | done        | —                                                                                                                     |
| harden-back-tests                 | [S2-23 firmer back-end tests](harden-back-tests.md)                                                         | done        | —                                                                                                                     |
| finance-credit-approval           | [S2-07 financial approval of credit-blocked orders](finance-credit-approval.md)                             | shipped     | [ADR-0022](../adr/0022-financial-approval-of-credit-blocked-orders.md)                                                |
| expose-order-ownership            | [S2-06.2 ownership of the order in the order detail](expose-order-ownership.md)                             | in-progress | [ADR-0012](../adr/0012-order-draft-ownership-and-price-snapshot.md), [ADR-0017](../adr/0017-order-read-visibility.md) |
| churn-risk-model                  | [S2-12 customer churn risk](churn-risk-model.md)                                                            | in-progress | [ADR-0020](../adr/0020-private-churn-scores-handoff-to-f27.md)                                                        |
| send-orders-to-erp                | [S2-05 send orders to the ERP](send-orders-to-erp.md)                                                       | done        | [ADR-0021](../adr/0021-erp-order-write-boundary.md), [ADR-0003](../adr/0003-erp-integration-boundaries.md)            |
| add-history-load-report           | [S2-11 history load report for the administrator](add-history-load-report.md)                               | in-progress | [ADR-0018](../adr/0018-legacy-history-generation-and-transaction.md)                                                  |
| fix-server-response-validation    | [S2-20 server response validation](fix-server-response-validation.md)                                       | done        | —                                                                                                                     |
| guard-contract-dates              | [S2-15 review: contract date range, ERP-based demo seed and guarded import](guard-contract-dates.md)        | in-progress | [ADR-0013](../adr/0013-contract-situation-computed-on-read-and-ends-on-is-last-day.md)                                |
| add-contract-deadlines            | [S2-15 contracts and notice deadline on the server](add-contract-deadlines.md)                              | in-progress | [ADR-0013](../adr/0013-contract-situation-computed-on-read-and-ends-on-is-last-day.md)                                |
| validate-order-submission         | [S2-04 order submission checks](validate-order-submission.md)                                               | done        | [ADR-0019](../adr/0019-confirm-prices-before-order-handoff.md)                                                        |
| tighten-order-tracking            | [S2-08 review follow-up](tighten-order-tracking.md)                                                         | in-progress | [ADR-0017](../adr/0017-order-read-visibility.md)                                                                      |
| add-order-tracking                | [S2-08 order list and order detail by role](add-order-tracking.md)                                          | in-progress | [ADR-0017](../adr/0017-order-read-visibility.md)                                                                      |
| load-legacy-history               | [Load the legacy order and receivable history](load-legacy-history.md)                                      | in-progress | [ADR-0018](../adr/0018-legacy-history-generation-and-transaction.md)                                                  |
| govern-ai-agent-runs              | [Govern AI agent runs](govern-ai-agent-runs.md)                                                             | in-progress | [ADR-0016](../adr/0016-ai-run-governance-boundary.md)                                                                 |
| handle-unreadable-request-body    | [S2-02 follow-up: a request body that cannot be read](handle-unreadable-request-body.md)                    | in-progress | [ADR-0014](../adr/0014-unreadable-request-bodies-are-client-errors-and-never-logged.md)                               |
| add-refused-product-codes         | [S2-02 refused product codes in the item errors](add-refused-product-codes.md)                              | in-progress | —                                                                                                                     |
| add-order-draft                   | [S2-02 order draft on the server](add-order-draft.md)                                                       | in-progress | [ADR-0012](../adr/0012-order-draft-ownership-and-price-snapshot.md)                                                   |
| database-tls-trust                | [Verified TLS between the API and the database](database-tls-trust.md)                                      | in-progress | [ADR-0011](../adr/0011-database-server-verification.md)                                                               |
| production-api-docs               | [API documentation closed in production](production-api-docs.md)                                            | shipped     | [ADR-0009](../adr/0009-portal-hosting-moves-to-vercel.md)                                                             |
| add-sales-dashboard               | [S1-16 weekly revenue and overdue customers](add-sales-dashboard.md)                                        | shipped     | [ADR-0008](../adr/0008-recife-business-calendar.md)                                                                   |
| add-customer-lookup               | [S1-18 customer search and record](add-customer-lookup.md)                                                  | shipped     | [ADR-0007](../adr/0007-seller-portfolio-and-credit-figures-on-read.md)                                                |
| bound-container-smoke-requests    | [S1-13 follow-up: bounded container smoke test requests](bound-container-smoke-requests.md)                 | shipped     | —                                                                                                                     |
| railway-delivery                  | [S1-15 Railway delivery](railway-delivery.md)                                                               | shipped     | [ADR-0005](../adr/0005-hosting-on-railway-and-supabase.md)                                                            |
| seed-test-users                   | [S1-06 test user provisioning](seed-test-users.md)                                                          | shipped     | —                                                                                                                     |
| record-erp-sync-runs              | [S1-13 record every synchronization round](record-erp-sync-runs.md)                                         | shipped     | [ADR-0003](../adr/0003-erp-integration-boundaries.md), [ADR-0006](../adr/0006-synchronization-run-records.md)         |
| erp-sync                          | [S1-05 ERP synchronization](erp-sync.md)                                                                    | shipped     | [ADR-0003](../adr/0003-erp-integration-boundaries.md), [ADR-0004](../adr/0004-seller-assignment-history.md)           |
| add-user-authentication           | [S1-01 user authentication](add-user-authentication.md)                                                     | shipped     | [ADR-0001](../adr/0001-session-strategy.md), [ADR-0002](../adr/0002-sign-in-throttling-strategy.md)                   |
| create-backend-foundation         | Create the backend foundation                                                                               | shipped     | —                                                                                                                     |

<!--
Add one row per change doc.
Possible status values: in-progress · shipped · deprecated
Leave "Related ADRs" as — when the change didn't meet the ADR trigger criteria.
-->
