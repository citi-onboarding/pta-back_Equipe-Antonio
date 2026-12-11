## ADDED Requirements

### Requirement: Manual customer refresh limit per user

The portal SHALL admit at most ten ERP-backed customer refresh starts per authenticated user in any rolling 60-second window. Access controls, the per-customer interval, and the existing scheduler cadence SHALL continue to apply independently.

#### Scenario: User reaches the refresh limit

- **WHEN** the user attempts an eligible refresh while ten of that user's starts are within the preceding 60 seconds
- **THEN** the portal returns 429 with Retry-After and makes no ERP request for that refresh

#### Scenario: Other user and oldest admission

- **WHEN** a different eligible user refreshes a customer, or the first user retries once the oldest admission leaves the window
- **THEN** the portal permits the refresh subject to the existing access and ERP availability rules
