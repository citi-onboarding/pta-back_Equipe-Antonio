## Context

The per-customer window stops repeated calls for a single customer. It cannot limit a user switching between customers.

## Decisions

Keep at most ten admission timestamps per user in PostgreSQL. An atomic upsert admits the next refresh only once the oldest retained admission is at least 60 seconds old. Charge the user's window immediately before reading the ERP with the existing refresh lease, after access, customer and cooldown checks. The user limit remains shared by multiple sessions and API instances.

## Risks / Trade-offs

A started ERP attempt consumes a slot even when the ERP fails. Deleting a user removes that user's state.
