## MODIFIED Requirements

### Requirement: Only the owning seller forwards

Only the authenticated SELLER who created the order, with a seller code and with the customer still in the seller's portfolio, SHALL forward it. A SELLER who cannot read the order SHALL receive the same 404, with the same body, as for an unknown id; a SELLER who reads it but may not forward it SHALL receive 403 (ADR-0036). A refused forward SHALL change nothing.

#### Scenario: Refuse who may not forward

- **WHEN** a forward has no session, comes from MANAGER, FINANCE or ADMIN, from another seller who does not hold the customer, from a seller who holds the customer but did not create the order, from an owner without a seller code or who lost the customer, or names an unknown id
- **THEN** the API returns respectively 401, 403, 404, 403, 403, 403 and 404, and the order and history do not change
- **AND** the answer to the other seller has the same body as the answer to an unknown id
