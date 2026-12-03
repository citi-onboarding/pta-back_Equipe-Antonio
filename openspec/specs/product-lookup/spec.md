# product-lookup Specification

## Purpose

Let signed-in sellers, managers and finance users find active products with their ERP list price, so an order can be built from the product table.

## Requirements

### Requirement: Active product search

A signed-in SELLER, MANAGER or FINANCE user SHALL be able to search products with a `search` text of 2 to 100 characters after trimming. The answer SHALL contain at most 20 products, only active ones, ordered by description and then code, each with only `code`, `description`, `unit` and `listPriceCents` (integer cents). A product SHALL match when the text is contained in its code or description, ignoring case and accents. The characters `%` and `_` SHALL be ordinary text. A missing, shorter or longer `search` SHALL be answered 400. ADMIN SHALL receive 403 and a request without a session 401.

#### Scenario: Active products match by description and code

- **GIVEN** active products "Cabo Flexível 2,5mm" (code `P00031`) and "Disjuntor 20A" (code `p00012`), and an inactive product "Cabo Antigo"
- **WHEN** a seller, a manager and a finance user each search `cabo` and `P0001`
- **THEN** each answer is 200 with `products` holding only the active matches, accent- and case-insensitive, and only the keys `code`, `description`, `unit` and `listPriceCents`

#### Scenario: Results are capped and ordered

- **GIVEN** 25 active products whose descriptions contain the text
- **WHEN** a user searches that text
- **THEN** exactly 20 products are returned, ordered by description and then code

#### Scenario: Wildcard characters are plain text

- **WHEN** a user searches `%%` or `__` and no product contains them
- **THEN** the answer is 200 with `products` empty

#### Scenario: Invalid search text is refused

- **WHEN** `search` is missing, has 1 character after trimming, or has 101 characters
- **THEN** the answer is 400

#### Scenario: Roles and session

- **WHEN** an ADMIN searches products
- **THEN** the answer is 403
- **AND** a request without a session is answered 401
