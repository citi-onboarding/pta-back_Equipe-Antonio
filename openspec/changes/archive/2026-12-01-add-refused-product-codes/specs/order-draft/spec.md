## MODIFIED Requirements

### Requirement: Replace the items of a draft

The owner of a DRAFT order SHALL be able to replace all its items with a list of `productCode` and `quantity`, and the answer SHALL be 200 with the same body as reading the draft. The price of each line SHALL be the product's ERP list price at that moment, read by the server; the request SHALL NOT carry a price, a subtotal, a total or a discount, and any such key, at the top level or in an item, SHALL be refused with 400 leaving the draft unchanged. Only active products SHALL be accepted. Lines of the same product SHALL be summed into one line. Quantities SHALL be integers from 1 to 9,999 (also after summing) and the list SHALL have at most 50 items. When the request is refused with 422 because products are inactive or unknown, the answer SHALL be a problem of type `product-not-available` listing every refused product code, sorted, in `productCodes`; when it is refused because a summed quantity is above 9,999, the problem SHALL be of type `quantity-too-large` listing every such product code, sorted, in `productCodes`. Every product SHALL be checked before the total is summed, so a refused product is reported even after a line that alone would overflow the total. A product whose unit is a metre unit (M or MT, ignoring case and spaces) SHALL be marked `needsReview` true with the quantity unchanged and no conversion; every other line SHALL have `needsReview` false. The subtotal of a line SHALL be quantity times unit price, the total the sum of the subtotals, all in integer cents, and a total above 2,147,483,647 cents SHALL be refused. An empty list SHALL empty the draft. Items SHALL be listed ordered by product code. A refused request SHALL leave the previous items and total untouched.

#### Scenario: Prices come from the table and duplicates are summed

- **GIVEN** a draft of Patrícia and active products A priced 1,890 cents and B priced 4,500 cents, neither in metres
- **WHEN** she replaces the items with A 40, A 10 and B 3
- **THEN** the answer is 200 with one line for A of quantity 50, unit price 1,890, subtotal 94,500, one line for B with subtotal 13,500, total 108,000 and `needsReview` false for both
- **AND** a second replacement removes every earlier line

#### Scenario: Metre items are flagged for review

- **GIVEN** products with unit `M`, `MT`, `m ` (lower case with a space) and `UN`
- **WHEN** the draft is replaced with quantity 300 of each
- **THEN** the first three lines have `needsReview` true with quantity 300, the `UN` line has false, and the total includes all of them

#### Scenario: Price or total sent by the client is refused

- **WHEN** the body carries `unitPriceCents`, `priceCents`, `subtotalCents`, `totalCents` or `discount`, at the top level or inside an item
- **THEN** the answer is 400 and the draft's items and total are unchanged

#### Scenario: Quantity and size limits

- **WHEN** a quantity is 0, -1, 1.5, "3" or 10,000, or `items` is missing, or the list has 51 items
- **THEN** the answer is 400 and nothing is saved
- **AND** quantities 1 and 9,999, 50 distinct lines and an empty list are answered 200, the empty list giving no items and total 0
- **AND** the same product twice with 6,000 and 6,000 is answered 422 of type `quantity-too-large` with that product code in `productCodes`, because the sum is above 9,999

#### Scenario: Inactive or unknown products are refused

- **WHEN** an inactive product or a code that does not exist is sent, alone or with valid lines
- **THEN** the answer is 422 of type `product-not-available` and the draft keeps its previous items and total
- **AND** `productCodes` lists exactly the inactive or unknown codes, sorted, and not the valid ones

#### Scenario: Every refused product is named, also after a line that overflows the total

- **GIVEN** a valid line whose total alone is above 2,147,483,647 cents, followed by two inactive products and a code that does not exist
- **WHEN** the replacement is sent
- **THEN** the answer is 422 of type `product-not-available` and `productCodes` lists the three codes sorted, not the overflow

#### Scenario: A total that does not fit is refused

- **WHEN** the replacement would give a total above 2,147,483,647 cents
- **THEN** the answer is 422 and nothing is saved

#### Scenario: Sending the same replacement twice

- **WHEN** the same replacement is sent twice
- **THEN** both answers are equal and the draft has no duplicated lines

#### Scenario: A failure while replacing keeps the previous items

- **GIVEN** a draft with items and a replacement that fails while being saved
- **WHEN** the replacement runs
- **THEN** the answer is 500 with a generic detail and the previous items and total remain exactly as before

#### Scenario: Concurrent replacements never mix

- **WHEN** two replacements with different bodies run at the same time, repeatedly
- **THEN** the final draft is exactly one of the two bodies and its total equals the sum of its lines
- **AND** a replacement racing a change of the order status to SENDING either applies before that change or is answered 409 with the items untouched
