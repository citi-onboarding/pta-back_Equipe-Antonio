## ADDED Requirements

### Requirement: Recovered documents show the interruption

A document still processing for an abandoned execution SHALL become failed in the same recovery operation. Later attempts to finish it MUST preserve the interruption outcome. It SHALL expose the processing step "A análise foi interrompida" to authorized readers, with no business result. A terminal or already deleted PDF MUST retain its existing state, and its absence MUST NOT block execution recovery.

#### Scenario: Abandoned processing document becomes readable as failed

- **WHEN** the next upload recovers an abandoned execution whose PDF is still processing
- **THEN** an authorized reader sees its failed status and interruption step, with no selected customer or classification

#### Scenario: Missing or terminal document

- **WHEN** an abandoned execution references a deleted or terminal document
- **THEN** the execution can be recovered and any existing terminal document remains unchanged

### Requirement: Server-built result schema mismatches are internal failures

When a triage result assembled by the server fails its response schema, the upload MUST return a generic 500 Problem Details. The diagnostic log SHALL contain the document ID and safe schema paths without values, error messages from Zod, document data, secrets or provider content. The stored document SHALL leave processing without a provisional business result. Ordinary model failure, unreadable PDFs and valid results retain their established behavior.

#### Scenario: Internal result schema mismatch

- **WHEN** the assembled classified, unreadable or failed result violates the schema, including when PDF parsing produced no page count
- **THEN** the API returns generic 500, the document is failed without a business result and the diagnostic log carries only the document ID and sanitized schema paths as diagnostic data

#### Scenario: Ordinary triage outcomes

- **WHEN** an enabled upload produces a valid result or the model reports an ordinary analysis failure or inability to read it
- **THEN** the upload keeps the documented 201 outcome and no internal result-schema diagnostic is produced

### Requirement: Unavailable analysis discards the upload body

For an authenticated caller with an upload role, an unavailable triage service SHALL drain the upload within a total-body limit of 10,065,536 bytes and return 503 Problem Details once that body has been received. It MUST NOT validate the PDF, open it, retain its bytes, create a document or call the provider. This path does not count toward the per-user upload allowance. A body above the discard limit SHALL be rejected with 413 and end the connection without buffering the remaining body. Existing authentication and authorization checks remain enforced.

#### Scenario: Unavailable triage receives a large PDF

- **WHEN** a SELLER or MANAGER uploads an 8 MB PDF while triage is unavailable
- **THEN** the client receives 503 without a connection reset, with no PDF parsing, write or provider call

#### Scenario: Disabled upload exceeds the discard limit

- **WHEN** a disabled upload crosses the total-body limit, including when sent without a declared length
- **THEN** the server rejects it with 413 and does not process or store its contents

#### Scenario: User cannot upload

- **WHEN** an anonymous caller or a role without upload permission submits a PDF
- **THEN** the authentication or authorization response remains 401 or 403, respectively

### Requirement: Internal failure appears in the public and operational contracts

The generated OpenAPI contract and D74 operations guide SHALL document the generic 500 for a triage upload result that fails the schema. The guide SHALL explain how to identify the safe diagnostic and how stale execution recovery affects the spending total.

#### Scenario: Contract and guide describe the runtime failure

- **WHEN** the generated upload operation and the operations guide are checked
- **THEN** both document the failure as a 500 Problem Details and the generated contract matches the runtime registration

## MODIFIED Requirements

### Requirement: PDF upload eligibility and limits

When analysis is available, the system SHALL accept one `application/pdf` document at `POST /api/v1/document-triage` from an authenticated SELLER or MANAGER when its content begins with `%PDF-`, its size is at most 10,000,000 bytes, and it has at most 30 pages. In that path, the system MUST reject an invalid upload before storing a document or calling the model. The original filename SHALL be made safe before storage and return while preserving safe Unicode characters within a documented length limit. The download header MUST carry a safe ASCII fallback and an encoded Unicode filename.

#### Scenario: PDF at both limits

- **WHEN** an authorized user uploads a valid 10,000,000-byte, 30-page PDF
- **THEN** the system accepts it for triage and records its size and page count

#### Scenario: Wrong media type or signature

- **WHEN** an authorized user uploads a file whose media type is not `application/pdf` or whose content does not begin with `%PDF-`, regardless of its extension
- **THEN** the system responds with 415 Problem Details without storing the file or calling the model

#### Scenario: Upload above either limit

- **WHEN** an authorized user uploads a PDF larger than 10,000,000 bytes or containing 31 pages
- **THEN** the system responds with 413 Problem Details without storing the file or calling the model

#### Scenario: Missing or malformed multipart file

- **WHEN** an authorized user sends an empty upload or a multipart request without exactly one file
- **THEN** the system responds with 400 Problem Details without storing a document or calling the model

#### Scenario: Unsafe filename

- **WHEN** the uploaded filename contains path separators, controls, quotes, line breaks or characters unsafe for an HTTP header
- **THEN** the stored and returned filename and download header contain a safe filename with none of those unsafe characters, and the file remains downloadable

#### Scenario: Safe accented and long filenames

- **WHEN** the submitted filename contains safe accents or exceeds the documented filename limit
- **THEN** safe Unicode is preserved up to the limit in storage and JSON, and the download uses a bounded, injection-safe encoded filename with an ASCII fallback
