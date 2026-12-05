## ADDED Requirements

### Requirement: Contract dates produce a representable deadline

Stored and imported contract terms MUST produce a notice deadline in the inclusive range 0001-01-01 through 9999-12-31. The import MUST also reject a start date before 0001-01-01. An invalid import MUST write nothing and MUST NOT reveal input values.

#### Scenario: Deadline before the supported range

- **WHEN** a contract ending on 0001-01-01 has one notice day
- **THEN** storage and import reject it

#### Scenario: Extreme notice days

- **WHEN** a contract ending on 2027-01-01 has 2147483647 notice days
- **THEN** storage rejects it without affecting other contracts

#### Scenario: Earliest supported deadline

- **WHEN** a contract ending on 0001-01-02 has one notice day
- **THEN** the terms are accepted and the deadline is 0001-01-01

#### Scenario: Start date before the supported range

- **WHEN** an imported row starts on 0000-06-01
- **THEN** the import rejects the file naming only the field path `0.startsOn`, without the value, while a row starting on 0001-01-01 is accepted

## MODIFIED Requirements

### Requirement: Demo contracts are seeded

Outside production, the seed SHALL write six fictional contracts numbered `DEMO-001` to `DEMO-006` for the ERP customers C0001 to C0006, with terms relative to the seed day that cover the four situations, an amendment and an auto-renewal. The seed MUST NOT create or change any customer. Before writing any contract it MUST check that all six customers exist; when any is missing it MUST write no contract and exit 1 with `Demo contracts need ERP customers C0001 to C0006; N are missing. Run pnpm sync:erp before pnpm db:seed.`, where N is the number of missing customers. The test accounts are written before this check and remain. Every run MUST rewrite all terms of the six demo contracts with that day's values, and MUST NOT change any contract whose number is not one of them. The seed sources MUST NOT contain a real contract number or a CNPJ.

#### Scenario: All customers exist

- **WHEN** the seed runs twice on the same day with customers C0001 to C0006
- **THEN** six demo contracts linked to C0001 to C0006 and the four test accounts exist, no customer is added, and the second run changes nothing

#### Scenario: Some customers missing

- **WHEN** the seed runs with C0006 missing
- **THEN** the exit code is 1, the message reports 1 missing customer, no contract exists, the four test accounts exist and no customer is added

#### Scenario: Demo terms are refreshed

- **WHEN** the demo contracts hold the terms of an earlier day, or a changed customer or minimum volume, and the seed runs today
- **THEN** every demo contract holds exactly the terms built for today

#### Scenario: Other contracts are untouched

- **WHEN** a contract whose number does not start with `DEMO-` exists and the seed runs
- **THEN** that contract is unchanged

#### Scenario: Seed content

- **WHEN** the seed data is built for a fixed day and the seed sources are read
- **THEN** the data covers the four situations, an amendment and an auto-renewal, the numbers match `DEMO-NNN`, and no source holds a `CF-` number, a formatted CNPJ or 14 consecutive digits

### Requirement: Real contracts are imported locally, all or nothing

The `import:contracts` command SHALL read a JSON file of strict rows, validate everything first, and write all rows in one transaction, updating by number so reruns do not duplicate. The file is the optional positional argument (default `secrets/contracts.json`, git-ignored, the path of the production guide), and `--confirm-production` may come before or after it. The command targets production when `NODE_ENV=production` or when the host of `DATABASE_URL` is not `localhost`, `127.0.0.1` or `[::1]` (so a remote staging database counts too); then, without `--confirm-production`, it MUST exit 1 with `Production requires --confirm-production.` before reading the file or the database. An unknown option, a repeated option or a second file MUST exit 2 with a usage line and read nothing. Any invalid row, duplicate number, unknown customer code, missing file or invalid JSON MUST exit 1 with nothing written. A database failure while reading or writing MUST exit 1 with `the database could not be read or written` and no detail of the error. Output MUST be one line of counts, or the kind of problem with field paths or counts, never a value from the file.

#### Scenario: Valid file, run twice

- **WHEN** a valid file of 3 rows with existing customers is imported twice, and a row is then changed
- **THEN** 3 rows exist, none duplicated, the changed row is updated and dates read back as written

#### Scenario: Invalid input writes nothing

- **WHEN** the file has a bad date, an unknown key, a minimum volume of 2147483648, a duplicate number, an unknown customer, is missing or is not JSON
- **THEN** the exit code is 1, no row is written (including valid rows) and the output contains no value from the file

#### Scenario: Write failure

- **WHEN** the database fails while writing
- **THEN** the exit code is 1, the output is the generic database message and no contract number or error detail reaches it

#### Scenario: Read failure

- **WHEN** the database fails while reading the customers
- **THEN** the exit code is 1, the output is the generic database message, no error detail reaches it and nothing is written

#### Scenario: Production without confirmation

- **WHEN** the command runs with `NODE_ENV=production`, or with `NODE_ENV=development` and a database host such as `db.example.com`, and a valid file but without `--confirm-production`
- **THEN** the exit code is 1, the output is `Production requires --confirm-production.` and nothing is read or written

#### Scenario: Local database outside production

- **WHEN** the command runs outside production against `localhost`, `127.0.0.1` or `[::1]` without `--confirm-production`
- **THEN** the file is imported

#### Scenario: Confirmation in any position

- **WHEN** the command runs in production with `--confirm-production` before or after the file path
- **THEN** the file is imported and the exit code is 0; and with `--confirm-production` alone, the default file `secrets/contracts.json` is used

#### Scenario: Invalid arguments

- **WHEN** the command runs with an unknown option, a repeated option or two file paths
- **THEN** the exit code is 2, the output is the usage line and nothing is read or written
