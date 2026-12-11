## Context

The per-customer window stops repeated calls for a single customer. It cannot limit a user switching between customers.

## Decisions

Keep at most five admission timestamps per user in PostgreSQL (S3-42 D2: five starts of about 2 ERP calls each stay under the quota of about 20 calls per minute). An atomic upsert admits the next refresh only once the oldest retained admission is at least 60 seconds old. Read the user's window first, before the customer window and the lease, and refuse a user over the limit there, so a refused request never holds the lease a round needs. Charge the window atomically immediately before reading the ERP with the existing refresh lease, after access, customer and cooldown checks, which settles a race between instances. The user limit remains shared by multiple sessions and API instances.

## Risks / Trade-offs

A started ERP attempt consumes a slot even when the ERP fails. Deleting a user removes that user's state.
