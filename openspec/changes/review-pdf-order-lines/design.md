## Context

See proposal.md. `submitOrder` is the only way out of DRAFT; retry and financial
approval start from orders that already went through it. Import lines are written
once, with the end of the import, and only `printed_text` changes later (purge).

## Goals / Non-Goals

Goals: a recorded, current human decision before a PDF order leaves DRAFT; no
product chosen on weak evidence. Non-goals: a review for manual orders, review
history, converting units.

## Decisions

- **Digest of items**: SHA-256 of `productCode:quantity` sorted by product, owned
  by the orders module. No price: a price change is not a change the seller made,
  and `commitSubmission` already guards prices.
- **The review request carries the items the screen showed.** The server compares
  them with the items read under the order row lock; a difference is 409 and
  nothing is stored. Rejected: sending back a digest from a second read, which
  could be newer than the quantities on screen.
- **One transaction**, locking the order row as `fillImportedItems` does. The
  orders repository exposes it with a step injected by `src/app` that writes the
  decisions and the review (ADR-0026). No module imports another.
- **Submit gate** reads, through the injected source, whether the order has PDF
  lines and which digest was reviewed. With lines, only the stored review counts;
  without lines, the S3-39 confirmation stays. `commitSubmission` keeps rejecting
  items that changed after the gate read them.
- **Evidence word**: normalized as in the catalog search, without digits, three
  letters or more, not "com", "sem", "por" or "para", and not part of the code.
  "Single best result" means a score strictly above the second. The candidate
  also needs a significant word in common, so a connector or number alone never
  creates an item.
- **Re-review replaces** the decisions and upserts the review row.

## Risks / Trade-offs

- [Stricter matching leaves more lines to review] -> intended; the seller adds the
  item, nothing is guessed.
- [A product that became sold by the metre after the review is not asked again]
  -> accepted: the seller reviewed that quantity.
- [An import still running writes lines without touching the order timestamp] ->
  only affects a draft whose items were typed by hand.
- [Orders drafted before this change need a review] -> intended (RN-10).

## Migration Plan

Additive migration, then back and web together. Rollback: revert both; the new
table and columns can stay.
