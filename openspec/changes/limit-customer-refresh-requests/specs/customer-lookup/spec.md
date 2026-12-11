## ADDED Requirements

### Requirement: Manual customer refresh limit per user

The portal SHALL admit at most five ERP-backed customer refresh starts per authenticated user in any rolling 60-second window. Access controls, the per-customer interval, and the existing scheduler cadence SHALL continue to apply independently.

#### Scenario: User reaches the refresh limit

- **WHEN** the user attempts an eligible refresh while five of that user's starts are within the preceding 60 seconds
- **THEN** the portal returns 429 with Retry-After, makes no ERP request for that refresh, and takes neither the customer's refresh window nor the synchronization lease

#### Scenario: Other user and oldest admission

- **WHEN** a different eligible user refreshes a customer, or the first user retries once the oldest admission leaves the window
- **THEN** the portal permits the refresh subject to the existing access and ERP availability rules
