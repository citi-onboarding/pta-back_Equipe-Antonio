## 1. SDD

- [x] 1.1 Define the empty seller code and per-response pagination scenarios from PR #29.

## 2. Red

- [x] 2.1 Write service tests for an empty seller code on both read paths and confirm the current behavior fails them.
- [x] 2.2 Write a repository boundary regression for the page and count transaction and confirm it fails.

## 3. Green

- [x] 3.1 Reject empty seller codes and run the service regressions.
- [x] 3.2 Read the page and count in a repeatable-read transaction and run the repository regression.
- [x] 3.3 Clarify the seller filter description and regenerate OpenAPI.

## 4. Refactor

- [x] 4.1 Review the diff for duplication. No structural changes were needed.

## 5. Consolidation

- [x] 5.1 Run formatting, verification, coverage, integration, build, and strict OpenSpec validation.
- [x] 5.2 Record verification evidence in the change summary for the PR review.
