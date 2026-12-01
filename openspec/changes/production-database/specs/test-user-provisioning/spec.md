## ADDED Requirements

### Requirement: Production seed protection

The test-user seed SHALL refuse to run in production before any database write.

#### Scenario: Production seed is invoked

- **WHEN** an operator runs the seed with NODE_ENV set to production
- **THEN** it fails with a clear message and creates no account
