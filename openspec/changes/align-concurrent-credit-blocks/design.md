## Context

See `proposal.md`. `commitSubmission` locks the order row and returns `not_draft` for any state other than DRAFT or SENDING, before computing a decision. Only a submission moves a DRAFT to CREDIT_BLOCKED.

## Decisions

- Inside the same transaction, a CREDIT_BLOCKED order is not refused at once. The ownership, portfolio, product and price checks run as for a DRAFT, and the stored lines and total must equal what this submission priced (the winner stored exactly that). The usual `decide` then runs with the live credit this request read.
- Only a `CREDIT_BLOCKED` decision (limit alone, price accepted) is returned. A passing decision, a price preview, another block reason, other content or any other state answers `order-not-draft`. Nothing is written in this path.
- The order timestamp is not compared in this path: the winner changed it. The content comparison replaces it.
- Rejected: returning the stored block without recomputing (the portal stores no credit figures, D47); serialising submissions in memory (does not hold across instances).

## Risks / Trade-offs

- A request that arrives after the first one committed reads CREDIT_BLOCKED up front and still gets `order-not-draft` → it is not concurrent; unchanged on purpose.
- The two requests may read different ERP values → each answers with its own read; when the later one no longer blocks, it answers `order-not-draft` and sends nothing.
