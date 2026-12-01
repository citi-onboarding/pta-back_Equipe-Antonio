## Why

DistriLux needs a separate production database with real accounts and ERP data. Provisioning must protect credentials, support recovery, and prevent test accounts from entering production.

## What Changes

- Refuse the test-user seed in production.
- Provide a validated and repeatable CLI for real accounts and private credential delivery.
- Document and rehearse secure database setup, backups, restoration, migrations and the first ERP synchronization.
- Preserve the current API, existing migrations and staging environment.

## Capabilities

### New Capabilities

- `production-user-provisioning`: Validate and provision real accounts with private credentials and recoverable failures.
- `production-database-operations`: Prepare, back up, restore and synchronize the production database.

### Modified Capabilities

- `test-user-provisioning`: Refuse test-user seeding in production.

## Impact

The change affects the seed, a provisioning script, tests, ignored private files and an operations guide. It adds no API route or migration. Passwords and ERP keys require protected handling. Operators use the existing ERP synchronization and observe only safe status and aggregate counts. Historical loading, API deployment, scheduling and portal changes remain outside scope.
