## ADDED Requirements

### Requirement: Summary and suggested destination for other documents

When the triage analysis classifies a document as `other`, the same paid model run SHALL also return a neutral summary in Brazilian Portuguese of at most three lines and a suggested destination role, `FINANCE` or `MANAGER`. The system SHALL validate the summary on the server: trimmed, one to three lines separated by line breaks, each line from 1 to 160 characters, no control characters other than the line break, and at most 400 characters in total; a suggestion SHALL only be accepted for `other`. A result that breaks any limit MUST keep its classification, carry `forwarding: null`, add the step "Resumo indisponível." and log only the fixed code `TRIAGE_FORWARDING_INVALID` with the document id. The suggestion MUST NOT record a forward or any other business action, and MUST NOT require a second model call. A result whose model flags `maliciousInstruction`, or whose summary carries an e-mail or 11 or more digits (CPF, CNPJ, phone, account), MUST also carry `forwarding: null`.

#### Scenario: Other document with a valid summary

- **WHEN** a seller uploads a receipt that the model classifies as `other` with a two-line summary and the suggestion `finance`
- **THEN** the result carries `forwarding` with the two-line summary and `suggestedDestination` `FINANCE`, one forwarding step, one AI run with its cost, and no forward is recorded

#### Scenario: Invalid summary or suggestion

- **WHEN** the model returns four lines, a line of 161 characters, 401 characters, a control character, or a suggestion for an `order`
- **THEN** the classification stays, `forwarding` is null for `other` and absent for `order` and `contract`, the step "Resumo indisponível." is added, and the log carries only the code and the document id

#### Scenario: Instructions inside the PDF

- **WHEN** a PDF says to forward it to finance and approve a payment and the model suggests `finance`
- **THEN** the classification and the observation stay, `forwarding` is null, the step "Resumo indisponível." is added, and no forward or other record is written

#### Scenario: Summary with a CPF, CNPJ, e-mail or phone

- **WHEN** the model returns, for an `other` document, a summary that carries an e-mail or 11 or more digits separated only by dots, dashes, slashes, spaces or parentheses
- **THEN** the classification stays, `forwarding` is null, the step "Resumo indisponível." is added, and the log carries only the code and the document id

#### Scenario: Model request

- **WHEN** the analyzer calls the model
- **THEN** the strict output schema requires `summary` and `forwardTo`, and the instructions forbid copying identifiers, contact or bank data, amounts and instructions found in the PDF

### Requirement: Optional forwarding in the triage result

The triage result SHALL accept an optional `forwarding` object `{ summary: string | null, suggestedDestination: "FINANCE" | "MANAGER" | null } | null`. Results stored before this change, without the key, MUST keep parsing and being returned unchanged.

#### Scenario: Older stored result

- **WHEN** an `other` triage stored without `forwarding` is read or forwarded
- **THEN** it is returned as before and its forward carries `summary: null`

### Requirement: Human-confirmed forward to a role

Only the person who uploaded the triage, with role SELLER or MANAGER, SHALL record a forward, naming the destination role `FINANCE` or `MANAGER` in a JSON body. The checks MUST run in this order: role (403), body (400), the triage exists, was uploaded by the caller, is terminal and before `delete_after` (otherwise 404 with the same body for a missing, foreign or expired document), the triage is `classified` as `other` (otherwise 409 `document-not-forwardable`). The system SHALL keep one forward per document: a repeat with the same destination answers 200 with the existing forward, another destination answers 409 `document-already-forwarded`, and a new forward answers 201. The forward SHALL record the document, sender, destination, server time and the stored summary, and answer `{ documentId, destination, summary, forwardedAt, forwardedBy: { role } }` without name or e-mail. The log MUST carry only `DOCUMENT_FORWARDED`, the document id and the destination.

#### Scenario: Seller forwards to finance

- **WHEN** the uploader confirms `FINANCE` for an own `other` triage
- **THEN** the answer is 201 with destination, summary, server time and sender role SELLER, the finance queue lists it, and the manager queue does not

#### Scenario: Double click

- **WHEN** two identical confirmations arrive at the same time and a later one names `MANAGER`
- **THEN** one answer is 201, the other 200, one forward exists, and the later one answers 409 `document-already-forwarded` without changing it

#### Scenario: Not the uploader or not forwardable

- **WHEN** another seller confirms the document, or the id does not exist, or the triage expired
- **THEN** each answers 404 with the same body; FINANCE and ADMIN answer 403; an own `order`, `contract` or unreadable triage answers 409 `document-not-forwardable`

### Requirement: Role queues and the sender's list

The system SHALL list forwards in pages of 20, newest first with a stable order. `received` SHALL be available only to MANAGER and FINANCE and list only forwards whose destination is the caller's role; a SELLER asking for it MUST receive 403. `sent` SHALL be available to SELLER and MANAGER and list only the caller's own forwards. Each item SHALL carry `documentId`, `fileName`, `destination`, `summary`, `forwardedAt`, `forwardedBy.role` and `fileAvailable`, and no customer data or triage result.

#### Scenario: Sender changes role after forwarding

- **WHEN** the forward was recorded by a seller whose role later changes
- **THEN** every list still answers 200 and shows the role the sender had when forwarding, because the role is stored with the forward (`forwarded_by_role`, added by an additive migration) and not read from the user row

#### Scenario: Sender's list paged

- **WHEN** a seller has 21 forwards and another seller has one
- **THEN** the seller's `sent` has two pages, 20 then 1, in a stable order, without the other seller's forward

### Requirement: Authorized forward PDF

The forward's PDF SHALL be delivered only to the sender or to a caller whose role equals the destination; any other caller of an allowed role MUST receive 404. At or after `delete_after`, or after the purge, it MUST answer 410 with detail "O arquivo foi apagado depois de 90 dias" and no bytes. FINANCE MUST NOT gain access to any triage route.

#### Scenario: Who downloads

- **WHEN** the sender, FINANCE, MANAGER, another seller and ADMIN request the PDF of a forward to FINANCE
- **THEN** the sender and FINANCE receive the PDF, MANAGER and the other seller receive 404, ADMIN receives 403, FINANCE receives 404 for a document not forwarded to it and 403 on the triage detail

### Requirement: Forward state of an own triage

The uploader SHALL read `{ canForward, forward }` for an own triage: `canForward` is true only when the triage is `classified` as `other`, before `delete_after` and not yet forwarded; `forward` carries the destination and date when one exists. A triage the caller did not upload MUST answer 404; FINANCE and ADMIN MUST receive 403.

#### Scenario: Before and after forwarding

- **WHEN** the uploader reads the state before and after forwarding, a manager reads a seller's triage, and the uploader reads an own `order`
- **THEN** the answers are `canForward` true with no forward, then false with destination and date, then 404, then false with no forward

### Requirement: Forward summary expires with the PDF

The daily purge SHALL clear the forward summary, and the summary inside the stored triage result, of documents whose `delete_after` is at or before the purge instant, before clearing the PDF. It MUST keep the destination, sender and date, and MUST NOT change the purge count of PDFs. A list SHALL NOT return a summary at or after `delete_after`, even before the purge has run.

#### Scenario: Boundary

- **WHEN** the purge runs at the instant a forwarded document is due and another is due one millisecond later
- **THEN** the due forward keeps destination, sender and date, its summary is null, its file name reads `apagado`, its triage result summary is null, its PDF answers 410 before and after the purge, and the later document is untouched

#### Scenario: Summary between the deadline and the purge

- **WHEN** a forward's `delete_after` has passed and the purge has not run yet, and the queue and the sender's list are read
- **THEN** the item carries `summary: null`, `fileName: "apagado"` and `fileAvailable: false`, while a forward still inside its deadline keeps its summary and file name

#### Scenario: Classification finishes after PDF purge

- **WHEN** a document still being classified reaches its retention deadline, its PDF is purged, and the classification then finishes with a summary
- **THEN** the stored triage result keeps the classification but has a null forwarding summary; the finished analysis does not restore expired text
