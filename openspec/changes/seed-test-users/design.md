## Context

S1-01 provides the user table, the unique email key, sign-in, and the password
hashing helper. Prisma already has a seed entry point. S1-05 uses a string
`sellerCode` for the ERP seller assigned to each synchronized customer.

## Goals / Non-Goals

**Goals:** Provision sign-in accounts predictably and store a seller code that
can be matched to ERP customers.

**Non-Goals:** Fetch ERP data during seeding, import the business user roster, or
implement portfolio authorization.

## Decisions

- Store the ERP code as nullable `User.sellerCode`, mapped to `seller_code`.
  A required field would force a backfill for existing accounts, including
  accounts without a seller assignment. The ERP code is stored as text to match
  S1-05 and avoids a dependency on the ERP synchronization migration.
- Store email inputs, roles, and the seller code in `prisma/seed-users.ts`.
  Normalize email to lowercase before looking it up by its unique key and before
  inserting it, matching sign-in and the database check constraint for lowercase
  emails. Preserve credentials and roles on reruns.
- Read `SEED_DEFAULT_PASSWORD` in the seed command and call the S1-01 password
  helper. Each new account receives a salted hash. Requiring this variable at
  API startup would couple sign-in and seeding unnecessarily.

## Risks / Trade-offs

- The test accounts share a password. Run the command against the intended test
  or demo database and provide the password outside version control.
- ERP assignments can change. Confirm the chosen seller has at least one assigned
  customer using an authorized source before marking the demo checklist item.
- The seeded accounts include ADMIN and are used on the public staging portal.
  The seed rejects passwords shorter than 16 non-blank characters, because
  sign-in only requires a non-empty password.

## Migration Plan

Apply the additive migration before running the seed. Existing rows keep their
credentials and have a null seller code. A previous application version can
continue to use the database with the new column present.
