## ADDED Requirements

### Requirement: Contract dates produce a representable deadline

Stored and imported contract terms MUST produce a notice deadline in the inclusive range 0001-01-01 through 9999-12-31. An invalid import MUST write nothing and MUST NOT reveal input values.

#### Scenario: Deadline before the supported range

- **WHEN** a contract ending on 0001-01-01 has one notice day
- **THEN** storage and import reject it

#### Scenario: Extreme notice days

- **WHEN** a contract ending on 2027-01-01 has 2147483647 notice days
- **THEN** storage rejects it without affecting other contracts

#### Scenario: Earliest supported deadline

- **WHEN** a contract ending on 0001-01-02 has one notice day
- **THEN** the terms are accepted and the deadline is 0001-01-01

## MODIFIED Requirements

### Requirement: Demo contracts are seeded

Outside production, the seed SHALL create six fictional contracts linked to dedicated fictional customers without requiring prior ERP sync. Reruns MUST preserve contract dates and repair links left by the earlier seed. The seed MUST NOT contain real contract identifiers or customer data.

#### Scenario: Empty database

- **WHEN** the seed runs twice against a migrated nonproduction database with no customers
- **THEN** six demo contracts and their demo customers exist, and rerunning preserves the contract dates

#### Scenario: All customers exist

- **WHEN** the seed runs after all demo customers already exist
- **THEN** the six demo contracts and four seeded users exist, without duplicates

#### Scenario: Some customers missing

- **WHEN** the seed runs with some of the dedicated demo customers missing
- **THEN** it creates the missing demo customers and ensures all six contracts are linked to them

#### Scenario: Seed content

- **WHEN** the seed builds the six demo contracts for a fixed day
- **THEN** they cover the four situations, include an amendment and auto-renewal, and contain no real identifiers
