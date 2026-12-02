## Why

The review of PR #21 (S2-02) found that a refused product gives no hint of which one it was: the 422 of the replacement of order items only says that "every product must exist and be active". The web (S2-03) will show the error on the line of the product, and the contract it starts from is the one published by S2-02, so changing it after the merge would break the web. This change is made before the merge.

## What Changes

- The 422 of `PUT /api/v1/orders/{id}/items` for inactive or unknown products becomes a problem of type `product-not-available` with `productCodes`, the sorted list of every refused code.
- The 422 for a summed quantity above 9,999 becomes a problem of type `quantity-too-large` with `productCodes`, the sorted list of every such code.
- Every product is checked before the total is summed, so a refused product is reported even after a line that alone would overflow the total (the error no longer depends on the order of the lines).
- The OpenAPI contract documents the new problem schema and `openapi.json` is regenerated.
- Non-goals: the 422 for more than 50 lines and for a total above 2,147,483,647 cents stay as they are, with no codes; no change to the status codes, the 409 problems, the request schemas, the migration or any other route.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `order-draft`: the requirement "Replace the items of a draft" now says which product codes a 422 refers to, and its scenarios for the sum above 9,999 and for inactive or unknown products carry them.

## Impact

- **API**: additive on the error body (new `type` values and an extra `productCodes` key on two existing 422 answers); the status codes do not change. `openapi.json` gains a schema and the 422 of the replacement points to it. S2-03 reads `productCodes` to point at the lines.
- **Database**: none.
- **Security**: product codes are not personal data and come from the request, so nothing new is exposed. The 403 and 404 behaviors do not change.
- **Observability**: the answers are problems, not logged errors; nothing new is logged.
- **Documentation**: the main spec `order-draft`, the S2-02 change summary and ADR-0012 stay; a short change summary is added.
