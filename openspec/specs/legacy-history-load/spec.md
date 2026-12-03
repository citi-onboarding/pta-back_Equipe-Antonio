# legacy-history-load Specification

## Purpose

Prepare and import DistriLux's legacy orders and receivables in a repeatable, auditable form while excluding records that cannot be reconciled safely with the ERP.

## Requirements

### Requirement: Complete legacy input validation

The history preparation SHALL require the customer workbook, order workbook and receivables file with their expected sheets, headers and supported encodings. The import SHALL validate the complete prepared dataset before any history write. A syntactically valid but empty business dataset MUST be rejected rather than treated as a successful load.

#### Scenario: Three valid files

- **WHEN** the operator supplies all three correctly structured legacy files and a complete ERP reference snapshot
- **THEN** preparation produces one complete generation of historical data and a reconciliation summary for each source file

#### Scenario: Missing or malformed source

- **WHEN** a required file, sheet or header is missing, or an input encoding cannot be read safely
- **THEN** preparation fails with a safe error and does not replace the previous complete prepared generation

#### Scenario: Missing or malformed prepared file

- **WHEN** an import input file is absent, has unexpected headers, contains an invalid value or references a missing related historical record
- **THEN** the import refuses the entire dataset before writing history or a completed run

#### Scenario: Empty business dataset

- **WHEN** all required files are structurally valid but contain no business rows
- **THEN** preparation or import rejects the generation without writing history or recording a completed load

### Requirement: Canonical historical values

Accepted historical records SHALL carry one canonical status, date and monetary representation. Monetary values MUST be integer cents. The resulting amounts SHALL be computed from validated quantity and unit price when a spreadsheet total lacks a cached value. Invalid or ambiguous values MUST NOT be silently coerced into accepted records.

#### Scenario: Mixed supported formats

- **WHEN** equivalent dates, currency amounts, statuses and quantities appear in supported spreadsheet formats
- **THEN** the prepared records have identical ISO calendar dates, integer cent amounts and canonical statuses, with each correction and its source line recorded

#### Scenario: Thousand-separated quantity

- **WHEN** an order line has text quantity `1.000` in a unit that permits whole quantities
- **THEN** its prepared quantity is 1000, never 1, and its total is recomputed from 1000 and the validated unit price

#### Scenario: Formula total has no cached result

- **WHEN** a valid item has a spreadsheet total formula without a cached result
- **THEN** the prepared total equals validated quantity multiplied by validated unit price in cents, without treating the missing cache as a zero total

#### Scenario: Excel numeric precision residue

- **WHEN** a numeric Excel unit price differs from an exact cent amount by at most BRL 0.000000001 due to numeric representation
- **THEN** the prepared item uses that exact integer-cent amount and computes its total from the validated quantity
- **AND** a textual price with a genuine fractional cent remains pending

#### Scenario: Invalid business value

- **WHEN** a date, amount, status, quantity or unit cannot be interpreted safely
- **THEN** the affected record is excluded from accepted history and has a pending reason linked to its original line

### Requirement: ERP-confirmed identity

The ERP SHALL be the authority for customer and product codes. A customer SHALL be accepted only by a unique ERP-confirmed CNPJ, an existing ERP code, a unique confirmed ERP code present elsewhere in the same order, or a unique name in the customer cross-reference whose CNPJ has been confirmed against the ERP. A name-only candidate without a confirmed code or CNPJ MUST remain pending. A product with no code SHALL be accepted only when its normalized description identifies exactly one code in the source and that code exists in the ERP product snapshot; conflicting or absent candidates MUST remain pending. A seller spelling MUST be linked to an ERP seller identity only through an approved mapping or an exact ERP identity; unresolved seller identities MUST remain pending.

#### Scenario: Spreadsheet name conflicts with ERP customer

- **WHEN** a customer CNPJ or direct code identifies one ERP customer but the legacy name differs
- **THEN** the historical record uses the ERP code and logs the source-name correction without replacing the ERP identity

#### Scenario: Name-only customer with a code elsewhere in the order

- **WHEN** a name-only line belongs to an order whose other lines all identify the same confirmed ERP customer code
- **THEN** the line uses that code and records how it was resolved

#### Scenario: Name linked through a confirmed customer cross-reference

- **WHEN** an order line contains only a company name and the customer workbook maps that unique normalized name to one CNPJ confirmed by the ERP
- **THEN** the line uses that ERP customer code and records the cross-reference correction

#### Scenario: Name-only customer without confirmed code

- **WHEN** a company name, including one containing digits, has no confirmed CNPJ or unique code from its order
- **THEN** the line stays pending with no guessed ERP customer code

#### Scenario: Product description resolves uniquely

- **WHEN** a missing product code has a description that maps to exactly one source code verified in the ERP catalog
- **THEN** the item uses that ERP product code and records the correction

#### Scenario: Conflicting product or customer candidates

- **WHEN** the source and ERP references imply more than one product or customer code, or an apparent code does not exist in the ERP snapshot
- **THEN** the line stays pending with a fixed conflict or missing-identity reason

#### Scenario: Seller spelling has no approved identity

- **WHEN** a line has no seller, or its seller spelling is not an exact ERP identity or part of an approved mapping
- **THEN** the line remains pending; the customer's current ERP seller is not substituted for the historical seller

### Requirement: Distinct historical order items

The prepared history SHALL retain each genuine source item once and SHALL exclude the duplicate occurrence of an exact or normalized near duplicate under the approved S1-10 comparison. The comparison MUST preserve distinctions in order, date, resolved customer, resolved seller, product, quantity, unit, unit price and status; a missing seller MUST NOT be treated as equal to a present seller. Every removed occurrence SHALL record its original line and duplicate reason.

#### Scenario: Exact and normalized duplicates

- **WHEN** two lines describe the same item under the S1-10 exact or normalized comparison
- **THEN** one item remains and the duplicate occurrence has a discard record linked to its source line

#### Scenario: Distinct same-product lines

- **WHEN** two lines in an order have the same product but differ in quantity, price, status, seller identity or another comparison field
- **THEN** both remain distinct or the unresolved line remains pending; neither is silently discarded as a duplicate

#### Scenario: Missing versus filled seller

- **WHEN** otherwise equal lines have respectively an empty and a confirmed seller identity
- **THEN** they do not collapse into one accepted item by duplicate matching

### Requirement: Canceled orders remain identifiable

Historical orders marked canceled SHALL remain identifiable as canceled, with their accepted items, and MUST NOT contribute to sales figures. Inconsistent statuses within one order MUST remain pending until resolved.

#### Scenario: Canceled order

- **WHEN** an order's validated status is canceled
- **THEN** it is stored as canceled and its amount contributes zero to any historical order-sales aggregate

#### Scenario: Conflicting order statuses

- **WHEN** the same order has both canceled and invoiced item statuses without an approved explanation
- **THEN** the affected order remains pending rather than choosing one status silently

### Requirement: Pre-October receivable boundary and unique title numbers

Legacy receivables SHALL be eligible only when emitted before 2026-10-01. Titles emitted on or after that date SHALL remain owned by the ERP copy and MUST NOT be loaded from the spreadsheet. A title number SHALL appear at most once in historical receivables. Conflicting copies and reversal rows SHALL be quarantined with reasons; no negative reversal amount shall be presented as positive revenue.

#### Scenario: Date boundary

- **WHEN** a legacy file contains otherwise valid titles emitted on 2026-09-30 and 2026-10-01
- **THEN** only the 2026-09-30 title is eligible for historical storage, while the later title is excluded with the ERP-cutoff reason

#### Scenario: Identical title copies

- **WHEN** the same pre-cutoff title number appears more than once with equivalent validated content
- **THEN** one historical title remains and each extra occurrence has a duplicate reason

#### Scenario: Conflicting title copies or reversal

- **WHEN** a pre-cutoff title number has conflicting content, or a row is a reversal with no approved business disposition
- **THEN** the affected title or reversal is quarantined and its reason is available for review

#### Scenario: ERP and history cannot count the same title

- **WHEN** a consumer sums titles issued in a period spanning 2026-10-01
- **THEN** the historical source contributes only earlier issue dates and the ERP source contributes dates from 2026-10-01, with each title number counted at most once

### Requirement: Line-level audit and balanced counts

Each read source row SHALL have a final `loaded`, `discarded` or `pending` outcome within its prepared generation. Corrections SHALL be associated with a loaded row, not counted as an extra final outcome. The preparation and import SHALL expose aggregate counts by source and fixed reason such that `read = loaded + discarded + pending`. Persisted decisions and linked run counts SHALL identify their preparation generation so that an approved later correction does not obscure the earlier decision. The audit SHALL identify the original file and line without storing personal contact names, phone numbers or email addresses.

#### Scenario: Correction and discard trace

- **WHEN** one source row is normalized and another is excluded as a duplicate
- **THEN** the first row has a loaded outcome plus its correction reason, the second has a discarded outcome plus its duplicate reason, and both carry exact source line numbers

#### Scenario: Balanced file summary

- **WHEN** a preparation generation finishes
- **THEN** each source file reports read, loaded, discarded, pending and corrected counts, and read equals the sum of the three final outcome counts

#### Scenario: Private contact fields

- **WHEN** the customer source contains a contact's name, phone or email
- **THEN** those contact fields are absent from prepared import files, persisted history/issues, logs and displayed diagnostics

#### Scenario: Decision changes in a later generation

- **WHEN** the same source line is pending in one generation and becomes accepted after an approved mapping in a later generation
- **THEN** both decisions remain attributable to their respective generations, and the latest completed run identifies the current generation's decision and counts

### Requirement: Complete and stable prepared generation

The prepared output SHALL be a complete generation tied to the exact source and ERP reference snapshot used to derive it. A failed preparation MUST leave the previous complete generation intact. Import MUST reject a changed or mixed generation before any history write.

#### Scenario: Preparation fails during publication

- **WHEN** writing or publishing one prepared output fails after some outputs have been staged
- **THEN** the previous complete generation remains usable and no mixed set of old and new files is published

#### Scenario: Snapshot or prepared file changes

- **WHEN** the ERP reference snapshot or any prepared file differs from the generation manifest presented for import
- **THEN** import refuses the generation before writing history

### Requirement: Dry run and guarded production write

The import SHALL offer a dry run that validates the complete generation and reports safe aggregate counts without changing history or run records. A production write MUST require explicit confirmation and a verified backup through the production procedure. The operator-visible target SHALL be limited to the database host; credentials and private source values MUST NOT be printed.

#### Scenario: Dry run

- **WHEN** the operator requests a dry run with a valid generation
- **THEN** the import reports per-file and per-reason counts and writes no historical record, issue, count or run

#### Scenario: Production confirmation missing

- **WHEN** production mode is active and the operator attempts a write without the exact confirmation flag
- **THEN** the command refuses before any database mutation

#### Scenario: Backup missing or unverified

- **WHEN** the production procedure cannot create and verify its database backup or cannot verify the target
- **THEN** it refuses to invoke the load command

#### Scenario: Safe target display

- **WHEN** the operator invokes a guarded write
- **THEN** the displayed database target contains only the host, without username, password, connection string or private source values

### Requirement: Atomic and repeatable historical load

An import SHALL leave at most one historical order, item and title for each accepted natural identity, and a second run with the same generation SHALL leave historical records and issue identities unchanged. A changed payload behind an existing identity MUST be rejected rather than silently overwrite history. Historical writes, issues and linked aggregate counts SHALL commit together or roll back together. A new database with only migrations and no ERP copies SHALL be sufficient for a synthetic rehearsal.

#### Scenario: First and identical second load

- **WHEN** the same valid prepared generation is imported twice
- **THEN** the second run changes no historical record or issue identity, and both attempts are separately auditable

#### Scenario: Changed payload under a natural identity

- **WHEN** a new generation assigns different business content to an identity already stored
- **THEN** the import refuses the conflicting generation before mutating historical data

#### Scenario: Accepted row missing from a later generation

- **WHEN** a new generation no longer contains an order, item or title that an earlier completed load stored (for example a title later classified as a reversal, or an item whose order remains)
- **THEN** the import fails with the fixed `conflict` outcome, writes no historical row, issue or count for that attempt, deletes nothing already stored, and removing loaded history requires a separately reviewed procedure

#### Scenario: Newly accepted row collides with a stored row

- **WHEN** a later generation accepts a previously pending source line whose item identity equals an item already stored from another source line
- **THEN** the import fails with the fixed `conflict` outcome and the stored history stays unchanged; a newly accepted line without such a collision still completes

#### Scenario: Write fails partway through

- **WHEN** a write fails after some historical rows have been staged
- **THEN** no row, issue or aggregate count from that attempt remains committed and its run never reports completed

#### Scenario: Fresh migrated rehearsal database

- **WHEN** a disposable database contains only the released migrations and empty ERP customer/product/receivable tables
- **THEN** a valid synthetic generation can be loaded and counted without requiring prior ERP synchronization

### Requirement: Exclusive and truthful load audit

Each write attempt SHALL have one `history_load` record in the shared run history with fixed-code outcome and linked aggregate counts for a completed load. A second concurrent writer MUST be refused without interleaving data. A failed attempt SHALL be marked failed without recording private error text; an abandoned running attempt SHALL be marked interrupted by a later attempt of the same kind.

#### Scenario: Completed run and linked counts

- **WHEN** a valid write commits
- **THEN** its `history_load` run reports completed and its associated per-source counts match the committed historical rows and issues

#### Scenario: Failed run

- **WHEN** a write fails after its run begins
- **THEN** its run reports a fixed-code failure, without exception text or personal data, and no partial history from that attempt is present

#### Scenario: Transaction deadline exceeded

- **WHEN** the write transaction exceeds its deadline
- **THEN** its run reports the fixed `timeout` failure instead of a generic write failure, and the operator sees at most the database error code, never its message

#### Scenario: Abandoned run

- **WHEN** an earlier `history_load` run remains running after an interruption and a later load starts
- **THEN** the earlier run becomes interrupted without changing ERP synchronization runs

#### Scenario: Simultaneous load

- **WHEN** two write attempts target the same database at the same time
- **THEN** at most one proceeds, while the other receives a fixed busy outcome and writes no history
