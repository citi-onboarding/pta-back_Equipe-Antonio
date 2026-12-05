## Purpose

Define how DistriLux evaluates early warnings for customer churn and delivers private risk scores for confirmed active buyers.

## ADDED Requirements

### Requirement: Historical churn and source coverage

The pipeline SHALL define churn as reaching 90 days without a billed order after a prior purchase. It SHALL derive historical features from records available at the snapshot and label examples only when the outcome can be observed.

#### Scenario: Billed orders and observed churn (T01, T02, T08)

- **WHEN** sales history contains repeated items on the same billed order, cancelled orders, customers without billed orders, or observation ending before an outcome is known
- **THEN** frequency counts unique billed orders, revenue sums validated item quantity times unit price, customers with no prior billed order are excluded, and censored outcomes do not become negative labels
- **AND** an observed 90-day event occurs 30 days after the last billed order is 60 days old if the inactivity continues

#### Scenario: Reconcile billing dates from eligible titles (T11)

- **WHEN** a billed order has eligible titles with the same order number and normalized customer code
- **THEN** use their common issue date as the billing date if it is between zero and three calendar days after the order date, counting the order once even when several installments share the date
- **AND** exclude missing matches, conflicting or reversed title groups, multiple issue dates, negative lags, and lags above three days from the title-based history and report the exclusions in aggregate
- **AND** an event clock uses the reconciled billing date, and a formal result requires verified observation coverage
- **AND** known omissions of billed orders keep the title-based result exploratory, including when the caller attests the source

#### Scenario: Recover a billed order line recorded by company name (T13)

- **WHEN** a billed order contains lines with the same order number and date, at least one direct customer code, and a line identified only by company name with no exact match in the CNPJ-verified customer mapping
- **THEN** recover the name-only line only when its full legal name uniquely identifies the same customer in the customer workbook and eligible titles for the order and customer have a consistent issue date within zero to three days and sum to the full validated order value
- **AND** preserve distinct legal suffixes, keep ambiguous or uncorroborated orders out of the reconciled history, and report recovered counts without identifiers

#### Scenario: Receivables at the historical snapshot (T05, T09, T10)

- **WHEN** records contain supported mixed date and amount formats, unpadded codes, a later payment, duplicate titles, status contradictions, conflicting copies, or reversals
- **THEN** supported values normalize to canonical codes, dates, and integer cents, payment dates determine historical open status, identical copies count once, and conflicts and reversals are quarantined independently of their input order
- **AND** receivable features are unavailable after the title coverage end, the latest issue or payment date in the title file, which exists even when no title is paid

### Requirement: Held-out model evaluation

The pipeline SHALL reserve a strictly later validation period with a gap beyond the training label horizon and freeze preprocessing, model choices, and band cutoffs before final validation.

#### Scenario: Temporal separation (T06, T09)

- **WHEN** the end of any training label horizon is on or after the validation start
- **THEN** the split is rejected
- **AND** a valid split fits model choices, preprocessing, calibration if applicable, and thresholds without using final validation

#### Scenario: Identical cohort and explicit lead time (T06, T08)

- **WHEN** the held-out window contains observed churn events and warning snapshots
- **THEN** the model and the strict greater-than-60-day baseline are evaluated on the same event cohort at least 30 days before the event, retaining misses with absent or late snapshots and counting each event at most once
- **AND** events outside the validation event window are excluded and the shorter-lead baseline is reported separately
- **AND** exactly 60 days does not trigger the strict rule and recall below 70% misses the target without rounding

#### Scenario: Same number of flagged customers (T15)

- **WHEN** the held-out window contains warning snapshots
- **THEN** alerts count only on snapshots with fewer than 90 days since the last billed order, and per-customer precision counts only snapshots whose 90-day outcome is observed by the cutoff
- **AND** the report shows customers flagged, alerts, per-customer precision, and the median lead of correct alerts for the model, the strict 60-day rule, and a day-threshold rule that flags the number of customers closest to the high band, choosing the lowest threshold on a tie
- **AND** the report states what the numbers show without claiming that the model exceeded the rule from recall alone, and the result section says so when the paired rule has at least the model's correct customers and median lead

#### Scenario: Evidence cannot establish final performance (T07, T08)

- **WHEN** the cohort is empty, billing dates or historical billing status are unverified, or source coverage cannot establish an outcome
- **THEN** the report marks the affected result non-evaluable, explains the missing evidence, and labels any proxy result as exploratory

#### Scenario: Exploratory cutoff inside input coverage (T14)

- **WHEN** an analyst chooses an earlier exploratory end date within the loaded billing history
- **THEN** the exploratory result uses only billed orders through that date, displays the chosen date in the report, and withholds model and score publication
- **AND** an exploratory cutoff cannot be combined with formal attestation or override an explicit verified-history cutoff
- **AND** formal attestation requires the title-issue billing source and exits with a usage error in order-date mode

### Requirement: Private score handoff and aggregate report

The pipeline SHALL publish scores for confirmed active buyers only when the model and inputs are valid. It SHALL document evaluation, source limitations, and construction-company sensitivity using aggregate information only.

#### Scenario: Stable downstream output (T01, T02, T04, T07)

- **WHEN** a valid model scores the same confirmed active buyers from identical inputs at the same snapshot date
- **THEN** the UTF-8 CSV has one row per eligible buyer with the header `customerCode,band,mainReason,scoredOn`, a band of high, medium, or low, a nonempty Brazilian Portuguese reason, and an ISO date
- **AND** the rows are reproducible on rerun and unresolved active statuses and buyers with no eligible order are excluded
- **AND** active buyers already 90 or more days without a billed order are excluded from the rows and counted in the report
- **AND** the reason states a fact that points to risk (a drop in spend or orders, no order in a window, or overdue titles) or the days since the last billed order

#### Scenario: Confirmed active customer aliases (T12)

- **WHEN** the customer workbook lists `Ativo` or `ok`, including differences in case or whitespace
- **THEN** both values identify an active customer and equivalent duplicate rows share one canonical status
- **AND** other unknown statuses and contradictory status records are excluded and counted for review

#### Scenario: Invalid input preserves prior outputs (T02, T03)

- **WHEN** a required source cannot be read or an invalid input or validation error interrupts training or scoring
- **THEN** the command fails without publishing partial files or changing prior outputs

#### Scenario: Private files and sensitivity (T07)

- **WHEN** the pipeline writes a report and any eligible scored or trained artifacts
- **THEN** customer-level artifacts and sensitive temporary files stay in ignored storage and the report excludes names and identifiable raw data
- **AND** the report compares the standard 90-day target with 120 days for construction customers over the whole history, on the same spells, using the current segment as a stated approximation, or explains why the comparison is non-evaluable
