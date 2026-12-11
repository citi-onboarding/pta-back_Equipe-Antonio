## ADDED Requirements

### Requirement: Simultaneous proposal requests pay one analysis

Proposal requests for the same document that arrive at the same server process while an analysis is running SHALL wait for it and answer the same pending proposal. At most one model analysis MUST be started for them. When that analysis fails, the next waiting request SHALL run its own. Requests for other documents MUST NOT wait.

#### Scenario: Two requests at once

- **WHEN** a manager sends two proposal requests for one document at the same time
- **THEN** both answer 201 with the same proposal ID, one model analysis runs and one agent run is recorded.

#### Scenario: The first analysis fails

- **WHEN** the first analysis fails while a second request for the same document waits
- **THEN** the first answers 503 and the second runs its own analysis and answers with the proposal.
