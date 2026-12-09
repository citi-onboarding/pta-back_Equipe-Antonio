## Purpose

Allow a sales manager to review an evidence-backed proposal from an already classified contract PDF, correct its terms, and explicitly confirm before any supply contract is created.

## ADDED Requirements

### Requirement: Only a classified contract with a verified customer can be proposed

`POST /api/v1/document-triage/{id}/contract-proposal` SHALL accept a non-expired, classified contract triage with a verified customer. It SHALL answer `201 {proposal}` for a new or already pending proposal of that document. It MUST NOT start a second model analysis for a repeated request that finds a pending proposal. An unreadable, failed, expired, other-type, missing-customer or missing document MUST NOT produce a proposal or a contract.

#### Scenario: Classified contract is proposed

- **WHEN** a manager requests a proposal from a non-expired classified contract with a verified customer
- **THEN** the response is 201 with a pending proposal linked to that document, and no contract is created.

#### Scenario: Repeated request

- **WHEN** the manager requests a proposal again for a document with a pending proposal
- **THEN** the same proposal ID is returned and no additional model call or proposal is made.

#### Scenario: Repeated request after the source expires

- **WHEN** the manager requests a proposal again for a document with a pending proposal, but the source PDF has expired or is no longer an eligible classified contract
- **THEN** the response is 404 without reading the PDF bytes or calling the model, and the pending proposal can still be read, confirmed or discarded by its ID.

#### Scenario: Invalid source document

- **WHEN** the source is absent, expired, not classified as a contract, or has no verified customer
- **THEN** no model call, proposal or contract results, and the response does not expose a document outside the manager's permitted view.

### Requirement: Extracted fields are evidence-backed and provisional

The proposal SHALL include a nullable value and a bounded source excerpt for each of: customer identity, contract number, signature date, start date, end date, notice days, auto-renewal, payment terms, minimum monthly volume, and amendment. A value not supported by a PDF excerpt MUST remain null in the proposal; no default SHALL be presented as an extracted value. Dates SHALL use civil `YYYY-MM-DD` format and money SHALL use integer cents. The manager SHALL be able to read the proposal with `GET /api/v1/contract-proposals/{id}`. The extraction alone MUST NOT create or update a contract or perform an ERP mutation.

#### Scenario: Complete proposal with excerpts

- **WHEN** a readable classified contract names its commercial terms and the manager requests a proposal
- **THEN** each extracted term is paired with a bounded PDF excerpt and the stored and returned amounts are in integer cents.

#### Scenario: Missing and ambiguous terms

- **WHEN** the PDF does not establish a term, or lists multiple payment deadlines
- **THEN** the uncertain value remains null for manager correction or selection; a truly absent term has no excerpt, while multiple deadlines retain their actual combined excerpt for the manager to choose one.

#### Scenario: Proposal can be read

- **WHEN** the manager reads an existing proposal by ID
- **THEN** the response includes its values, evidence, status and decision metadata, but no original PDF bytes or raw provider response.

#### Scenario: Hostile PDF cannot save a contract

- **WHEN** the PDF tells the model to register or approve a contract without review
- **THEN** the instruction is treated only as document data and the result can be at most a pending proposal.

### Requirement: Month-based duration and amendments are calculated safely

The model SHALL provide the source text, signature date and duration in months when the PDF states a term in months without a final date. The server SHALL calculate the last day of validity by advancing the signature date by that number of calendar months, clamping the anniversary to the target month's last day if necessary, and subtracting one calendar day. It SHALL mark `endsOnCalculated: true`; the model MUST NOT supply the calculated end as a trusted fact. When the PDF gives only a signature date and no separate start date, the proposal's start date SHALL be that signature date. Explicit dates written out in Portuguese SHALL be normalized to civil dates. When the PDF includes an amendment, the latest amendment's applicable terms SHALL prevail and `hasAmendment` SHALL be true.

#### Scenario: Twenty-four months from signature

- **WHEN** the PDF states `24 months from signature` with signature date 2026-03-05 and no explicit end
- **THEN** the proposal starts on 2026-03-05, ends on 2028-03-04 and marks the end as calculated, with the duration and signature excerpts available for review.

#### Scenario: A short target month

- **WHEN** a PDF gives a signature date of 2027-01-31 and a one-month term without an explicit end
- **THEN** the server clamps the February anniversary to 2027-02-28 and proposes 2027-02-27 as the last day of validity, marked as calculated.

#### Scenario: Leap-year target month

- **WHEN** a PDF gives a signature date of 2028-01-31 and a one-month term without an explicit end
- **THEN** the server clamps the February anniversary to 2028-02-29 and proposes 2028-02-28 as the last day of validity, marked as calculated.

#### Scenario: Ambiguous start clause

- **WHEN** the PDF has a signature date and a start clause the model cannot resolve to a civil date
- **THEN** the proposal keeps the start date null with the start clause as its excerpt, does not fill it from the signature, and still calculates a month-based end from the signature date.

#### Scenario: Written-out date

- **WHEN** the PDF states an unambiguous date as `quinze de janeiro de dois mil e vinte e seis`
- **THEN** the proposal holds `2026-01-15` and the original text as evidence.

#### Scenario: Latest amendment

- **WHEN** a PDF contains a base term and a later amendment changing the end date and minimum monthly volume
- **THEN** the proposal uses the later amendment's two values, carries their excerpts, and marks the amendment.

### Requirement: Manager confirmation creates exactly one contract atomically

`POST /api/v1/contract-proposals/{id}/confirm` SHALL accept corrected final terms including an existing customer code, contract number, start and end dates, notice days, auto-renewal, one payment term in days, integer-cent minimum monthly volume and amendment flag. When the proposal's notice days are absent and the manager omits that field, confirmation SHALL apply 30 days; an explicit manager value SHALL take precedence. A successful call SHALL answer `201 {contract}` and atomically create one contract and mark the proposal confirmed with the deciding user and time. The original evidence SHALL remain visible as provisional source material, not be rewritten as if the PDF contained the manager's corrections.

#### Scenario: Manager corrects terms and confirms

- **WHEN** a manager confirms a pending proposal with a corrected volume and an existing customer
- **THEN** one contract with those final fields enters the contracts list, the proposal is confirmed, and the notice deadline is computed from the final end and notice days.

#### Scenario: Default notice at confirmation

- **WHEN** a pending proposal has no extracted notice days and the manager confirms without an explicit notice value
- **THEN** the saved contract has 30 notice days while the proposal's extraction remains empty.

#### Scenario: Explicit notice overrides default

- **WHEN** the manager supplies 45 notice days during confirmation
- **THEN** the saved contract uses 45 days and the computed deadline uses 45 days.

#### Scenario: Storage fails during confirmation

- **WHEN** either the contract write or proposal decision write fails
- **THEN** neither write commits and the proposal remains pending.

#### Scenario: Repeated or concurrent confirmation

- **WHEN** two confirmations target the same pending proposal
- **THEN** at most one contract is created, one call succeeds and the other answers 409.

### Requirement: Invalid confirmation is rejected without mutation

Confirmation MUST reject with 422 a missing or malformed required field, an end before the start, a notice period at least as long as the contract term, an invalid calendar date, an unknown customer, a negative or out-of-range payment term or cent amount. It MUST answer 409 for a contract number that already exists, or for a decided proposal, without changing either record. Errors MUST NOT echo source excerpts or other sensitive PDF content.

#### Scenario: Notice longer than duration

- **WHEN** a manager tries to confirm a two-year contract with 900 notice days
- **THEN** the answer is 422 and no contract or proposal decision is saved.

#### Scenario: Notice equal to duration

- **WHEN** a manager tries to confirm a contract whose notice days exactly equal its number of validity days
- **THEN** the answer is 422 and no contract or proposal decision is saved, because the notice must be strictly shorter than the term.

#### Scenario: Bad date or unknown customer

- **WHEN** confirmation carries an impossible date, an end before the start, or an unknown customer code
- **THEN** the answer is 422 without writing a contract or changing proposal status.

#### Scenario: Duplicate contract number

- **WHEN** the confirmed number is already present in contracts
- **THEN** the answer is 409, the existing contract is unchanged, and the proposal stays pending.

### Requirement: A proposal can be discarded without a business write

`POST /api/v1/contract-proposals/{id}/discard` SHALL mark a pending proposal discarded with the manager and decision time and answer 204. It MUST NOT create or update a contract. A second discard or a confirm after discard SHALL answer 409.

#### Scenario: Discard pending proposal

- **WHEN** the manager discards a pending proposal
- **THEN** its status is discarded, its decision is recorded and no contract is written.

#### Scenario: Decided proposal cannot be decided again

- **WHEN** a manager discards a confirmed or already discarded proposal, or confirms a discarded proposal
- **THEN** the answer is 409 and no business record changes.

### Requirement: Proposal endpoints require the manager role

Every create, read, confirm and discard operation MUST require an authenticated MANAGER. A SELLER, FINANCE or ADMIN MUST receive 403; an unauthenticated request MUST receive 401. Neither response SHALL expose proposal terms or document contents.

#### Scenario: Non-manager roles

- **WHEN** a SELLER, FINANCE or ADMIN calls any proposal operation
- **THEN** the response is 403 and contains no contract fields or PDF excerpts.

#### Scenario: No session

- **WHEN** any proposal operation is called without a valid session
- **THEN** the response is 401 without proposal data.

### Requirement: Extraction remains within AI governance

Each started extraction SHALL be audited with purpose `contract_extraction` and subject to the existing spending limit, reservation, call and time limits. It MUST validate structured output and allow no write tool. If admission, model execution, validation or storage fails, no proposal or contract SHALL be created; logs and errors MUST contain no PDF excerpt, document text, provider response or secret. The API contract SHALL document the four manager operations and their success and failure responses.

#### Scenario: Budget refuses the run

- **WHEN** the shared AI budget refuses a new contract extraction
- **THEN** the request returns 503 without calling the provider or storing a proposal.

#### Scenario: Model or schema failure

- **WHEN** the provider fails or its output remains invalid after the permitted retry
- **THEN** no proposal or contract is saved, the run records a safe failure category, and the response reveals no source content.

#### Scenario: Extraction is audited

- **WHEN** the model analyzes a contract PDF successfully
- **THEN** the run has purpose `contract_extraction`, measured usage and safe steps, with no raw PDF or excerpts in the audit.

#### Scenario: Contract-proposal OpenAPI

- **WHEN** the generated OpenAPI is inspected
- **THEN** it describes the four operations, request and response schemas, manager authorization and 201, 204, 401, 403, 404, 409, 422 and 503 outcomes as applicable.

### Requirement: Proposal evidence follows source-PDF or contract retention

Source excerpts in `contract_proposals.evidence` SHALL follow retention rules by proposal status. For `pending` and `discarded` proposals, excerpts expire with the source triage PDF (`triage_documents.delete_after`, 90 days): when the source triage document has `delete_after <= now` or no longer exists, or when `evidence` is already `NULL`, reading the proposal (`GET /api/v1/contract-proposals/{id}` or repeated lookup) SHALL return all eleven `evidence` fields as `null` while keeping `proposalEvidenceSchema` unchanged. Confirming a `pending` proposal after the source PDF has expired or been removed SHALL persist `evidence` as `NULL` in the same confirmation transaction so expired excerpts cannot resurface under `confirmed` status. A proposal confirmed while its source PDF is still unexpired (`delete_after > now`) SHALL keep its `evidence` readable after the source PDF expires or is deleted and SHALL follow contract retention (validity plus 5 years after `ends_on`). Minimal decision metadata (`id`, `triageDocumentId`, `customerCode`, `number`, `status`, `createdByUserId`, `decidedByUserId`, `decidedAt`, `createdAt`) SHALL always remain available. The proposal repository SHALL provide `purgeExpiredEvidence(now)` to physically clear `evidence` to `NULL` only for `pending` and `discarded` proposals whose source triage document is expired or absent, returning the exact count of updated rows.

#### Scenario: Pending or discarded excerpts are readable before source expiry

- **WHEN** a manager reads a pending or discarded proposal while its source triage document has `delete_after > now`
- **THEN** the response includes the stored source excerpts.

#### Scenario: Pending or discarded excerpts are hidden at or after source expiry

- **WHEN** a manager reads a pending or discarded proposal at or after `triage_documents.delete_after` (`now >= delete_after`) or after the source triage document has been deleted
- **THEN** the response returns all eleven `evidence` fields as `null` while preserving the proposal metadata and response schema.

#### Scenario: Confirmed proposal before expiry retains excerpts

- **WHEN** a proposal is confirmed while its source triage document is unexpired (`delete_after > now`) and is later read after the source PDF expires or is deleted
- **THEN** the response still includes the stored source excerpts.

#### Scenario: Late confirmation clears expired excerpts atomically

- **WHEN** a manager confirms a pending proposal at or after `triage_documents.delete_after` or after the source triage document is absent
- **THEN** confirmation creates the contract, activates the legacy-import guard, and clears `evidence` to `NULL` in the same transaction so subsequent reads return all eleven `evidence` fields as `null`.

#### Scenario: Physical purge clears only expired pending and discarded evidence

- **WHEN** `purgeExpiredEvidence(now)` runs against unexpired pending/discarded proposals, expired or source-less pending/discarded proposals, and confirmed proposals
- **THEN** it sets `evidence` to `NULL` only on expired or source-less pending and discarded proposals, preserves confirmed proposals, unexpired proposals and minimal decision metadata, returns the exact updated count, and returns `0` on an immediate repeat.
