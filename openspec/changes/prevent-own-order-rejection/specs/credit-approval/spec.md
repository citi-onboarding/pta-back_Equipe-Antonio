## MODIFIED Requirements

### Requirement: Only finance and the manager decide

The finance queue, approval and rejection SHALL be allowed only to authenticated FINANCE and MANAGER users, checked before the request is validated. Nobody SHALL approve or reject an order they created, whatever their current role. None of these operations SHALL read an amount, price or total from the request.

#### Scenario: Refuse who may not decide

- **WHEN** the queue, an approval or a rejection is requested without a session, or by SELLER (the owner or another) or ADMIN, even with an invalid id or body
- **THEN** the API returns 401 or 403, makes no ERP call and changes nothing

#### Scenario: Never approve an own order

- **WHEN** a user who created an order and is now MANAGER approves it
- **THEN** the API returns 403, makes no ERP call and changes nothing

#### Scenario: Never reject an own order

- **WHEN** a user who created an AWAITING_FINANCE order and is now FINANCE or MANAGER rejects it
- **THEN** the API returns 403, makes no ERP call and preserves the order and its status history
- **AND** a different FINANCE or MANAGER user may still reject that order
- **AND** a non-AWAITING_FINANCE order still returns the existing 409 before the creator check
