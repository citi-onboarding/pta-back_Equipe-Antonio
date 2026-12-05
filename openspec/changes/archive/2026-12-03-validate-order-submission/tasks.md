## 1. SDD

- [x] 1.1 Record S2-04 scope, the provisional S2-02 head and the observable submission scenarios.
- [x] 1.2 Verify the sender, quote and credit-block audit contracts with S2-05, S2-06 and S2-07 before wiring. Contracts recorded in this design and in ADR-0019 after Antonio's review (D47, D48): the block audit stores no note and the sender stays the `OrderSender` port until S2-05 wires it. Antonio records them in the S2-05, S2-06 and S2-07 cards in the closing phase.

## 2. Red

- [x] 2.1 Add ERP client tests for customer detail, filtered and complete titles, returned identity, safe typed failures, deadline handling and retry rules (T06, T07).
- [x] 2.2 Add HTTP and OpenAPI tests for submission access, input, status codes, conflict payloads and quote headers (T08, T12).
- [x] 2.3 Add PostgreSQL tests for live credit and eligibility, precise boundaries, seller authorization and failures (T01–T04, T06, T08).
- [x] 2.4 Add tests for price consent, audit rollback, competing writes, sender acknowledgements and CORS exposure (T05, T09–T12).
- [x] 2.5 Run the narrow tests first and record intended failures with their commands and output.
- [x] 2.6 Add and run the submission use-case unit tests for live credit, authorization, quote handling and sender acknowledgement.
- [x] 2.7 Run the PostgreSQL transition, concurrency, app composition and browser CORS tests and record their intended failures.

## 3. Green

- [x] 3.1 Implement the two logical reads with the existing client policy and deadline.
- [x] 3.2 Implement submission eligibility, credit, repricing and explicit quote acknowledgement.
- [x] 3.3 Implement the guarded transaction, audit notes and post-commit sender handoff.
- [x] 3.4 Register the HTTP route, validate its inputs and response shapes, and regenerate OpenAPI. Run the route and contract tests and record passing output.
- [x] 3.5 Compose the submission dependencies in the app and expose the quote header to allowed browser origins.

## 4. Refactor

- [x] 4.1 Clarify the ERP client's expected 404 handling, remove temporary Red assertions and rerun the ERP client and synchronization tests.
- [x] 4.2 Share the order-not-draft problem identifier, reuse the router service type in tests and rerun the order route, service and OpenAPI suites.
- [x] 4.3 Isolate price quote confirmation from the rest of the use case, use the production port types in the unit tests and rerun the targeted suites.
- [x] 4.4 Reuse the stored-item lookup and comparison when validating the locked draft and applying accepted price updates.

## 5. Consolidation

- [x] 5.1 Run format, typecheck, strict OpenSpec, lint, unit, coverage, PostgreSQL integration and build gates on the provisional base. Rerun existing draft coverage.
- [x] 5.2 Record the change summary and submit-time repricing ADR boundary.
- [x] 5.3 Revalidate on the current S2-02 branch and obtain the independent Gate 2 verdict for the actual base and head. Superseded: S2-02 is in `develop`, merged here in 7.1, and Antonio's review replaced the Gate 2 verdict.
- [x] 5.4 Prepare the PR with the investigation, gate evidence and CI checks. Revalidate against `develop` when S2-02 lands, before retargeting the PR (T13).
- [x] 5.5 Confirm OpenSpec archival separately. Archived after section 7; the merge and the DocuData approval stay with Antonio.

## 6. Gate 2 corrections

- [x] 6.1 Specify and reproduce the three implementation findings and extend the acceptance cases on the reviewed base.
- [x] 6.2 Reject duplicate title identifiers, distinguish stale snapshots from a non-DRAFT state, and publish the HTTP parser responses. Rerun Red selections as Green.
- [x] 6.3 Reuse the same validation problem type in the middleware and OpenAPI without changing the generated contract.
- [x] 6.4 Run the repository gates on the corrected head and request a fresh independent verdict. Replaced by section 7 and its gates.

## 7. Review corrections (Antonio's session, 03/12)

- [x] 7.1 Merge `develop` with S2-08 and renumber the ADR to 0019 (D43, D44).
- [x] 7.2 Keep DRAFT for any reason other than the limit alone and return that block before the price preview (D30).
- [x] 7.3 Read the titles with `tamanho=50` in up to 3 pages, checked across pages (D28).
- [x] 7.4 Use a 15-second deadline for the submission reads (D34).
- [x] 7.5 Lock the customer and discount the orders in transit inside the transaction (D29).
- [x] 7.6 Store SEND_ERROR and answer 503 when the sender fails (D31).
- [x] 7.7 Log ERP and sender failures and block a customer missing in the ERP (D48).
- [x] 7.8 Limit submissions to 10 per minute per user (D34).
- [x] 7.9 Document `ORDER_PRICE_QUOTE_SECRET` and require the submission port in the repository.
- [x] 7.10 Store no note on system transitions (D47).
