## ADDED Requirements

### Requirement: Minimum time between session-triggered ERP rounds

The portal SHALL wait five minutes between starts initiated by administrator sessions. Scheduler-triggered and CLI rounds SHALL retain their existing cadence and shared lease behavior.

#### Scenario: Session trigger inside the interval

- **WHEN** no round is active, there is no ERP cooldown, and an administrator triggers a round less than five minutes after a session-triggered start
- **THEN** the portal returns 429 with Retry-After, makes no ERP calls and records no new run

#### Scenario: Interval boundary and scheduler independence

- **WHEN** a session trigger arrives at the five-minute boundary, or a scheduler trigger arrives during the session interval, with a free lease and no ERP cooldown
- **THEN** the round can start
