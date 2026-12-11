## Context

The scheduler and administrators use the same lease and record started rounds in PostgreSQL.

## Decisions

Record whether the start came from a session. Check the most recent session start while holding the existing lease, after checking the upstream cooldown and before opening the run. The lease serializes that check and the run insert across replicas. Legacy runs default to false. The secret and CLI bypass the session check and do not update its window.

## Risks / Trade-offs

The first session run after deployment can start immediately. A rejected session trigger does not open a run or alter the ERP cooldown.
