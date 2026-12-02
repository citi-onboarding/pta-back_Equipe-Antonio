## Context

See proposal.md. In `src/modules/orders/orders.service.ts` the helpers `sumQuantities` and `priceItems` throw the first problem they meet: a quantity above 9,999 aborts before products are read, and `priceItems` aborts at the first inactive or unknown product, in the middle of summing the total, so an overflow raised by an earlier line hides a refused product that comes later.

## Goals / Non-Goals

**Goals:** name every product behind a 422 that is about products; make the answer independent of the order of the lines; keep the contract additive.

**Non-Goals:** codes for the other 422 (they are not about one product); changing statuses; any new route.

## Decisions

**D1 Extension key `productCodes`.** A sorted array of strings, as an extension of the Problem Details (like `reasons` of the 409). Sorted, so the answer is stable. _Rejected:_ a message that lists the codes (clients would parse text); only the first code (the web would need one round trip per code).

**D2 Two problem types.** `https://node-boilerplate.dev/problems/product-not-available` for inactive or unknown products and `https://node-boilerplate.dev/problems/quantity-too-large` for a summed quantity above 9,999, so the web tells them apart by `type` as it does for the 409s. _Rejected:_ one type for both (the web would have to guess from the detail).

**D3 Validate every product before summing.** `priceItems` first collects the refused codes (missing from the read, or inactive) and throws once, then sums with the overflow guard. The quantity check collects every code above 9,999 before anything is read. The order of the checks stays: lines above 50, quantities, products, total. _Rejected:_ keeping the single pass (the overflow could hide a refused product, which the gate 2 review pointed out).

**D4 One OpenAPI schema.** `OrderRuleProblem`: the problem schema with `productCodes` optional, used for the 422 of the replacement. It is optional because the 422 for more than 50 lines and for the total carries none.

## Risks / Trade-offs

- A caller that matched the old 422 by its detail text breaks → there is no such caller yet (S2-03 starts from this contract), and the detail keeps its meaning.
- The list can hold up to 50 codes (the request is capped at 50 items) → the answer stays small.
