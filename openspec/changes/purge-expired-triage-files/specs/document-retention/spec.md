## Purpose

Ensures customer PDF bytes are removed after their recorded retention deadline while the authorized triage history and AI cost records remain available.

## ADDED Requirements

### Requirement: Deadline-bounded PDF purge

The system SHALL clear the PDF content and replace the filename with `apagado` only for triage documents whose `delete_after` is at or before the purge instant. It SHALL also clear `order_import_lines.printed_text` derived from expired or missing triage documents. It SHALL also clear `contract_proposals.evidence` of `pending` and `discarded` proposals whose source triage document is expired or missing, through the S3-04 `purgeExpiredEvidence`, and SHALL keep the excerpts of proposals confirmed before their source expired (ADR-0027). It MUST retain triage records, results, other order line fields, and AI execution records and costs. In a retained result, it SHALL replace the observation quoting a printed CNPJ that matches no customer in reach with `CNPJ apagado` and a classified triage's `reason` with `Motivo apagado`, also when the analysis completes after the purge.

#### Scenario: Boundary and retained history

- **WHEN** a purge runs at a controlled instant with one document due exactly then and another due one millisecond later
- **THEN** only the due document loses its PDF content and receives filename `apagado`, while both triage rows and their AI execution costs remain

#### Scenario: Repeat and concurrent purge

- **WHEN** a purge is repeated or two purges overlap
- **THEN** a document is counted at most once and a completed purge does not alter already purged documents

#### Scenario: Derived order line text expires

- **WHEN** the daily or local purge runs with printed text sourced from a due triage document and another source whose deadline is in the future
- **THEN** only the due source's printed text is cleared, other order line fields remain, and the response count includes only PDF documents cleared

#### Scenario: Contract proposal excerpts expire

- **WHEN** the daily or local purge runs after the source PDFs of a pending proposal and of a proposal confirmed before expiry reached `delete_after`
- **THEN** the pending proposal's `evidence` becomes `NULL`, the confirmed proposal keeps its excerpts, and the response count includes only PDF documents cleared

#### Scenario: Failure before a batch commits

- **WHEN** storage fails during a purge batch
- **THEN** that batch makes no partial changes and the next invocation can continue from documents still holding PDF bytes

#### Scenario: Analysis completes after purge

- **WHEN** an in-flight analysis completes after its due PDF has been purged
- **THEN** its terminal triage and steps remain, but neither its stored filename nor its result JSON regain the original filename, PDF bytes, printed unmatched CNPJ, or AI reason

### Requirement: Scheduler and local invocation

The system SHALL expose `POST /api/v1/document-triage/purge-expired` for callers with the configured `X-Sync-Secret`, returning `200 { "purged": <non-negative integer> }`, and SHALL provide a local command for the same purge. No user session role alone SHALL authorize the endpoint.

#### Scenario: Authorized scheduler invocation

- **WHEN** the configured secret is sent in `X-Sync-Secret`
- **THEN** the endpoint runs the purge and returns its count

#### Scenario: Missing, wrong, or unconfigured secret

- **WHEN** a caller sends no secret, a wrong secret, or any secret while `SYNC_CRON_SECRET` is unset
- **THEN** the endpoint responds 401 and no document is changed

#### Scenario: Session alone

- **WHEN** an authenticated user of any role calls the endpoint without the scheduler secret
- **THEN** it responds 401 and no document is changed

#### Scenario: Local command

- **WHEN** an operator runs `pnpm triage:purge`
- **THEN** it runs the same retention operation and reports only the purge count and timestamp

### Requirement: Authorized reads after purge

The system SHALL keep a purged terminal triage in its authorized list and detail responses with filename `apagado`. Its file endpoint SHALL return 410 Problem Details with detail `O arquivo foi apagado depois de 90 dias`. The server MUST NOT deliver PDF bytes at or after `delete_after`, including before the daily purge runs. Existing owner/manager scope and terminal-state restrictions SHALL remain.

#### Scenario: Purged triage remains in history

- **WHEN** the uploader or manager lists or reads a purged terminal triage
- **THEN** it appears with filename `apagado` and its prior result and steps remain available

#### Scenario: Purged download

- **WHEN** an authorized reader downloads a purged triage
- **THEN** the response is 410 Problem Details with the prescribed detail and no PDF bytes

#### Scenario: Expired before the daily purge

- **WHEN** the deadline has arrived but the scheduled purge has not run
- **THEN** the file is not downloadable and no PDF bytes are returned

#### Scenario: Unauthorized or missing record

- **WHEN** a seller requests another seller's purged triage or a missing ID
- **THEN** list scope stays restricted and detail/file respond 404 without disclosing whether a record exists

### Requirement: Count-only purge evidence

Every completed purge invocation SHALL log its timestamp and the number of documents purged. Logs MUST NOT include any filename, PDF content, secret, or document identifier.

#### Scenario: Safe completion log

- **WHEN** a purge completes with zero or more documents
- **THEN** one completion event contains the count and timestamp and contains no document metadata or secret
