## MODIFIED Requirements

### Requirement: Seller portfolio

A SELLER SHALL find and open only customers currently assigned to that user's seller code or with a recorded transfer from that code. Both comparisons SHALL be exact (same case, no trimming). The seller code SHALL be read for every request, so a change in the user, the customer or the transfer history applies to the next request. For a SELLER, a search SHALL omit customers outside the portfolio, and the record of an existing customer outside the portfolio SHALL be answered exactly like a code that does not exist: 404 `application/problem+json` with the same `type`, `title` and `detail`, so the codes that exist cannot be discovered (RN-08, ADR-0036). A SELLER without a seller code SHALL receive an empty search result and 403 on every record, including a code that does not exist. MANAGER and FINANCE users SHALL see customers of every seller.

#### Scenario: Seller cannot find another seller's customer

- **GIVEN** a customer Juliana has never served
- **WHEN** Juliana searches its company name, its CNPJ with and without punctuation, or its code
- **THEN** each answer is 200 with `customers` empty

#### Scenario: Seller cannot open another seller's customer

- **WHEN** Juliana opens the record of that customer
- **THEN** the answer is 404 `application/problem+json` with the same `type`, `title` and `detail` as for a code that does not exist, and no company name, CNPJ, limit or receivable data

#### Scenario: Seller without a seller code

- **GIVEN** a SELLER whose seller code is empty
- **WHEN** the seller searches any text, opens an existing customer or opens a code that does not exist
- **THEN** the search answers 200 with `customers` empty and both record requests answer 403

#### Scenario: Seller code must match exactly

- **GIVEN** a seller whose code differs from the current seller code or the recorded former seller code only in case or by a trailing space
- **WHEN** the seller searches or opens one of those customers
- **THEN** nothing is found and the record answers 404

#### Scenario: Portfolio changes apply to the next request

- **GIVEN** a seller who opened a customer's record and found it in a search
- **WHEN** the synchronization moves the customer to another seller
- **THEN** the next search still lists the customer and the next record has `access: FORMER_SELLER` and only the seller's own titles
- **AND** when the seller's own seller code is changed, the next requests use the new value without a restart

#### Scenario: Missing code for a seller with a portfolio

- **WHEN** a seller with a seller code opens a code that does not exist
- **THEN** the answer is 404

#### Scenario: Manager and finance see every seller

- **WHEN** a manager or a finance user searches or opens customers of different sellers
- **THEN** every customer is found and opened

#### Scenario: Reverse transfers preserve each seller's own access (T06)

- **GIVEN** one customer transferred from Juliana to Patrícia and another transferred from Patrícia to Juliana
- **WHEN** both sellers open both records
- **THEN** each has full access to the customer she holds and sees only the titles from her own period for the customer she lost

#### Scenario: Transfer history takes effect on the next request (T11)

- **GIVEN** a customer now held by Patrícia with no transfer yet recorded, and Juliana receives an empty search and 404 for its record
- **WHEN** a transfer from Juliana to Patrícia is recorded and Juliana repeats the requests in the same session
- **THEN** the search lists the customer and the record grants former-seller access
