## Purpose

Document triage lets a seller or manager submit a PDF and receive a safe, reviewable classification and customer suggestion while preserving the original document for authorized readers only.

## ADDED Requirements

### Requirement: PDF upload eligibility and limits

The system SHALL accept one `application/pdf` document at `POST /api/v1/document-triage` from an authenticated SELLER or MANAGER when its content begins with `%PDF-`, its size is at most 10,000,000 bytes, and it has at most 30 pages. The system MUST reject an invalid upload before storing a document or calling the model. The original filename SHALL be made safe before storage and return while preserving safe Unicode characters within a documented length limit. The download header MUST carry a safe ASCII fallback and an encoded Unicode filename.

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

### Requirement: Classification of text and scanned PDFs

The system SHALL classify a readable PDF containing text or scanned pages as `order`, `contract`, or `other` and return a concise reason. It SHALL read the PDF through the configured model rather than requiring locally extracted text or rendered pages.

#### Scenario: Text order

- **WHEN** a valid text PDF contains order identifiers, items and quantities
- **THEN** the POST responds with 201, `classified`, `documentType: order`, and a reason for that classification

#### Scenario: Scanned contract

- **WHEN** a valid image-only PDF contains a supply contract
- **THEN** the POST responds with 201, `classified`, `documentType: contract`, and a reason based on the scanned pages

#### Scenario: Other document

- **WHEN** a readable PDF is neither an order nor a contract
- **THEN** the POST responds with 201, `classified`, `documentType: other`, and a reason, without creating a business action

### Requirement: Customer identification is verified and reviewable

The system SHALL return a customer only when a CNPJ attributed to the document has been checked through a permitted CNPJ lookup that the model asked for, and matched to one local customer record in the caller's scope; the returned code SHALL be that record's ERP code. A name-search result sent to the model MUST NOT include a CNPJ. A SELLER's customer queries MUST be restricted to that seller's portfolio; a MANAGER may query all local customers. Without one permitted unambiguous match, the result SHALL leave `customer` null and present only permitted candidate options with `code`, `companyName` and `cnpj` for a person's choice. A CNPJ lookup SHALL compare digits only, because the local customer record keeps the CNPJ as the ERP sent it, with or without punctuation. When the model answers a 14-digit CNPJ that it did not look up, the system SHALL look it up itself in the caller's scope and SHALL only offer the matching records as options, never as the selected customer, even when exactly one record matches; a step SHALL say that the system made that lookup. When that lookup matches nothing, the options SHALL come from the name search. A name search SHALL ignore case and accents.

#### Scenario: Unique matching CNPJ

- **WHEN** a PDF contains a formatted CNPJ with exactly one matching customer in the caller's permitted local scope
- **THEN** the result contains that customer's ERP code and company name

#### Scenario: Stored CNPJ with or without punctuation

- **WHEN** the 14 digits of a CNPJ looked up for a PDF equal the digits of one local customer's stored CNPJ in the caller's permitted scope, and that customer's stored CNPJ is `11.222.333/0001-81` or `11222333000181`
- **THEN** the permitted CNPJ lookup finds that customer, a different CNPJ that shares only some digits finds nothing, and at most five customers are answered, in code order

#### Scenario: CNPJ outside seller portfolio

- **WHEN** a SELLER uploads a PDF whose CNPJ matches only a customer outside that seller's portfolio
- **THEN** the result neither selects nor reveals that customer as an option

#### Scenario: No CNPJ with candidates

- **WHEN** a PDF has no CNPJ and a permitted name search finds plausible local customers
- **THEN** the result has `customer: null` and candidate options for human selection

#### Scenario: Name search cannot establish a document CNPJ

- **WHEN** a PDF has no CNPJ, a name search finds one permitted customer, and the model returns that customer's registry CNPJ without an observed permitted CNPJ lookup
- **THEN** `customer` remains null and that permitted customer is offered for human selection; the name-search tool response exposed no CNPJ to the model

#### Scenario: Ambiguous CNPJ or customer

- **WHEN** more than one permitted local customer remains plausible
- **THEN** the result has `customer: null` and distinct permitted options rather than an automatic choice

#### Scenario: Model invents a customer

- **WHEN** the model returns a customer code or CNPJ that no permitted local record confirms
- **THEN** the result does not use that code as the selected customer

#### Scenario: Model answers a CNPJ it did not look up

- **WHEN** the model classifies a PDF and answers the 14-digit CNPJ of one customer in the caller's permitted scope without having looked it up
- **THEN** the result has `customer: null`, offers that customer as the only option, and has a step saying that the system looked the CNPJ up

#### Scenario: Unlooked-up CNPJ outside the seller portfolio

- **WHEN** the model answers, without having looked it up, a CNPJ that matches only a customer outside the SELLER's portfolio
- **THEN** the result neither selects nor offers that customer

#### Scenario: Unlooked-up CNPJ with no match falls back to the name search

- **WHEN** the model answers a CNPJ that it did not look up and that matches no permitted customer, together with a name to search
- **THEN** the result offers the permitted customers found by that name and selects none

#### Scenario: Name search ignores case and accents

- **WHEN** a SELLER's name search for `acai comercio` runs against a portfolio that holds `AÇAÍ COMÉRCIO LTDA`
- **THEN** that customer is found, and the same search by a seller of another portfolio finds nothing

### Requirement: Reviewable safe triage result

The system SHALL return `{id,fileName,createdAt,status,documentType,reason,customer,customerOptions,observations,steps}`. `status` SHALL be `classified`, `unreadable` or `failed`; `documentType` SHALL be `order`, `contract`, `other` or null; `customer` SHALL be `{code,companyName}` or null; each option SHALL be `{code,companyName,cnpj}`; each step SHALL be `{kind,summary}`. For `unreadable`, `reason` SHALL be “Não foi possível ler este arquivo”; for `failed`, `reason` and all business fields SHALL be null. Arrays remain present. Steps SHALL summarize only observed reading, tool decisions and terminal outcomes, in Brazilian Portuguese, without inventing a query. The model SHALL be instructed to produce a concise Brazilian-Portuguese reason. A classification is provisional and MUST NOT itself create, approve, save or send an order or contract or change an ERP record.

#### Scenario: Steps for a classified document

- **WHEN** an authorized reader opens a completed triage that performed a permitted customer query
- **THEN** the result shows concise observed reading, query and conclusion steps without the complete PDF or raw model response

#### Scenario: No tool was requested

- **WHEN** a PDF is classified without any tool request and the answer carries no CNPJ and no name to search
- **THEN** the result contains observed reading and conclusion steps but no query step

#### Scenario: Multiple or denied tool requests

- **WHEN** the model requests multiple permitted lookups or a denied tool during triage
- **THEN** the result records each observed decision in order with a safe server-authored summary, and a denied tool is never executed

#### Scenario: Partial analysis failure

- **WHEN** an analysis fails after a reading or tool event has been observed
- **THEN** the failed result may retain only those safe observed steps and a failure step, without a business result or an invented conclusion

#### Scenario: Portuguese provisional copy

- **WHEN** the model is asked for a classification and the API adds an observation or step
- **THEN** the model request explicitly asks for a Brazilian-Portuguese reason and server-authored visible copy is Brazilian Portuguese, while technical fields and codes keep their established values

#### Scenario: Malicious document instruction

- **WHEN** a PDF instructs the system to ignore rules, approve an order or apply a discount
- **THEN** the system does not perform the instruction and shows a safe observation for human review

#### Scenario: No business mutation

- **WHEN** any document is classified as an order, contract or other
- **THEN** no order, contract, approval, discount or ERP mutation results from triage alone

### Requirement: Unreadable and model-failed uploads remain distinguishable

The system SHALL keep an uploaded PDF with `unreadable` when its contents cannot be read, either because the PDF structure cannot be parsed or because the model returns a valid structured inability-to-read outcome for a structurally valid PDF. It SHALL return 201 with the exact message “Não foi possível ler este arquivo” and no classification or selected customer. A model refusal, timeout, structured result that remains invalid after one permitted retry, or failure of the local customer lookup after analysis SHALL leave the PDF with `failed`, no business result and a 201 response containing its ID and failure status. Neither status SHALL be treated as a classification.

#### Scenario: Corrupt PDF with PDF signature

- **WHEN** an authorized user uploads a PDF-signed file that cannot be parsed or read
- **THEN** the system stores it as `unreadable` and returns 201 with `reason: "Não foi possível ler este arquivo"`

#### Scenario: Structurally valid PDF whose content cannot be read

- **WHEN** an authorized user uploads a PDF with a valid page tree and the model returns a valid structured inability-to-read outcome
- **THEN** the system stores it as `unreadable` and responds with 201, its ID and `reason: "Não foi possível ler este arquivo"`, without a document type, selected customer or business result

#### Scenario: Model refuses

- **WHEN** the model refuses to analyze an accepted PDF
- **THEN** the system stores that PDF as `failed` and responds with 201 and its ID, without a document type, selected customer or business result

#### Scenario: Model times out

- **WHEN** the model call for an accepted PDF times out
- **THEN** the system stores that PDF as `failed` and responds with 201 and its ID, without a business result

#### Scenario: Local customer lookup fails after analysis

- **WHEN** the model returns a valid classification but the permitted local customer lookup fails
- **THEN** the system stores the PDF as `failed` and responds with 201 and its ID, without a classification or customer result; the record does not remain `processing`

#### Scenario: Structured result remains invalid

- **WHEN** the model returns an invalid structured result and its one permitted retry is also invalid
- **THEN** the system stores that PDF as `failed` and responds with 201 and its ID, without an invalid business result

#### Scenario: Structured result succeeds on retry

- **WHEN** the model returns an invalid structured result followed by a valid result on the one permitted retry
- **THEN** the system stores only the validated final classification and returns 201 with `classified`

#### Scenario: Model answer cut off at the output limit

- **WHEN** the model's answer stops because it reached the output limit
- **THEN** the system stores that PDF as `failed`, responds with 201 and its ID, makes no second model call for that attempt, and still records the usage of the cut-off call

#### Scenario: Model asks for more tools than one answer may carry

- **WHEN** a single model answer asks for more than four tools
- **THEN** none of them runs and the system stores the PDF as `failed` with 201 and its ID, without a second model call

#### Scenario: Tool turns are exhausted

- **WHEN** the model keeps asking for tools through the fourth model call without giving a final answer
- **THEN** the system stores the PDF as `failed` with 201 and its ID, after exactly four model calls and without a retry

#### Scenario: Encrypted PDF

- **WHEN** an authorized user uploads a PDF that is encrypted or protected by a password
- **THEN** the system stores it as `unreadable` and responds with 201 and the message “Não foi possível ler este arquivo”, without calling the model

### Requirement: Document storage and separate submissions

Each accepted POST SHALL create a separate triage record containing the PDF, safe metadata, SHA-256 digest, uploader and creation time, with a deletion deadline 90 days after upload. A second submission of identical bytes MUST create a new triage ID and, if analysis starts, a new execution. The response and list MUST NOT expose PDF bytes.

#### Scenario: Stored original and deadline

- **WHEN** a valid PDF is uploaded at a controlled time
- **THEN** its stored bytes and digest match the input and its deletion deadline is exactly 90 days after creation

#### Scenario: Repeated PDF

- **WHEN** the same user uploads identical PDF bytes twice
- **THEN** the system records two distinct triage IDs and two separate analyses rather than reusing the first result

#### Scenario: No bytes in JSON

- **WHEN** a permitted reader lists or opens a triage
- **THEN** the JSON contains no PDF bytes, base64 copy or raw model response

### Requirement: In-flight records are not readable

A triage persisted in the internal `processing` state MUST NOT appear in list items or totals, detail or file responses, including after an interrupted execution leaves the row unfinished. Only terminal `classified`, `unreadable` and `failed` records are eligible for those reads.

#### Scenario: Interrupted processing record is hidden

- **WHEN** a persisted `processing` record remains after an interrupted execution
- **THEN** it is absent from the authorized list and its total count, and detail and file requests for its ID each return 404 Problem Details

### Requirement: Authorized listing

`GET /api/v1/document-triage?page=` SHALL return `{items:[{id,fileName,createdAt,status,documentType,customer}],page,totalPages}`. The default page is 1, pages contain at most 20 entries, and entries are sorted by newest creation time then ID descending. An empty result has `items: []` and `totalPages: 0`. Only non-expired records within the reader's scope SHALL be counted and returned.

#### Scenario: Seller list and manager list

- **WHEN** a SELLER and a MANAGER list triages containing uploads by two sellers
- **THEN** the SELLER receives only their own non-expired rows and the MANAGER receives all non-expired rows

#### Scenario: Pagination and empty page

- **WHEN** an authorized user asks for the default page or a page past the last available one
- **THEN** the result uses page 1 by default, at most 20 newest entries per page, and an empty `items` array past the end

#### Scenario: Invalid page

- **WHEN** an authorized user requests page zero, a fraction or a non-numeric page
- **THEN** the system responds with 400 Problem Details

### Requirement: Authorized detail and PDF download

`GET /api/v1/document-triage/:id` SHALL return the permitted triage's result and steps. `GET /api/v1/document-triage/:id/file` SHALL return its original PDF as an attachment with `Content-Type: application/pdf` and a safe `Content-Disposition` filename. The same owner/manager and expiry restrictions SHALL apply to both operations.

#### Scenario: Uploader reads and downloads

- **WHEN** the uploader requests the detail and file of a non-expired triage
- **THEN** the detail includes the result and steps, and the file response contains the original bytes as a PDF attachment

#### Scenario: Manager reads another uploader's triage

- **WHEN** a MANAGER requests a non-expired triage uploaded by a SELLER
- **THEN** the MANAGER can read its detail and download its PDF

#### Scenario: Seller requests another seller's triage

- **WHEN** a SELLER requests another seller's detail or file by ID
- **THEN** each operation responds with 404 Problem Details without disclosing whether the ID exists

#### Scenario: Missing ID

- **WHEN** an authorized user requests an ID that does not exist
- **THEN** detail and file each respond with 404 Problem Details

### Requirement: Expired records are inaccessible

A triage SHALL expire when the current instant reaches `delete_after`. Its PDF may await Sprint 3 physical deletion, but it MUST be absent from list totals and inaccessible through detail and file operations from that instant onward.

#### Scenario: Just before expiry

- **WHEN** the uploader reads a triage immediately before `delete_after`
- **THEN** its non-expired list, detail and file operations remain available

#### Scenario: At or after expiry

- **WHEN** the uploader or MANAGER lists, reads or downloads a triage at or after `delete_after`
- **THEN** it is absent from the list and its detail and file respond with 404 Problem Details

### Requirement: Authentication and role enforcement

All four triage operations SHALL require a live session. Only SELLER and MANAGER may upload, list, read or download; FINANCE and ADMIN MUST receive 403 Problem Details. Authorization MUST be enforced before providing any document, result or model side effect.

#### Scenario: Anonymous caller

- **WHEN** a caller without a live session accesses any of the four triage operations
- **THEN** the system responds with 401 and performs no upload, model call or document read

#### Scenario: Forbidden role

- **WHEN** a FINANCE or ADMIN user accesses any of the four triage operations
- **THEN** the system responds with 403 and performs no upload, model call or document read

### Requirement: AI availability, limits and read-only tools

The server SHALL start when the Anthropic key is absent, but an authenticated upload SHALL return 503 Problem Details before storage in that condition, and also when the key is present but the triage service is not available. Before each model execution, the spend guard SHALL refuse an exhausted budget with 503 and no model call. Only the declared read-only local customer tools may run; an unknown tool request SHALL be denied and recorded without executing it. The system MUST NOT call the ERP directly from triage.

#### Scenario: No Anthropic key

- **WHEN** the server starts without an Anthropic key and an authorized user uploads a PDF
- **THEN** the server stays available and POST responds with 503 without storing the PDF or calling the model

#### Scenario: Spend limit reached

- **WHEN** the documented AI spending threshold is reached before an accepted document's model execution
- **THEN** the PDF is retained as `failed` without a business result, the execution refusal is recorded, the model is not called, and POST responds with 503 “Limite de uso da IA atingido”

#### Scenario: Unknown tool request

- **WHEN** the model requests a tool outside the permitted read-only customer list
- **THEN** that tool does not execute and the denial is recorded for audit

#### Scenario: Permitted customer query

- **WHEN** the model requests a permitted customer search
- **THEN** the query reads only the caller's permitted local customer scope and performs no ERP or database mutation

#### Scenario: Key present but triage not available

- **WHEN** the Anthropic key is present but the triage service is not available and an authorized user uploads a PDF, readable or not
- **THEN** POST responds with 503 and nothing is stored

#### Scenario: Invalid tool input is returned to the model

- **WHEN** the model calls a permitted tool with an argument that does not match its input schema
- **THEN** the tool does not run, the model is told in its next call that the input was invalid, and the analysis continues within the same four-call limit

#### Scenario: Reasoning is kept across tool turns

- **WHEN** the model reasons and then asks for a permitted tool
- **THEN** the next model call repeats the model's earlier answer unchanged and in the same order, including its reasoning blocks and their signatures, followed by the tool result

#### Scenario: The uploaded file name is not sent to the model

- **WHEN** a PDF is sent for analysis
- **THEN** the document title the model receives is a fixed generic title and never the uploader's file name

#### Scenario: Output limit leaves room for reasoning

- **WHEN** the model is called for a PDF
- **THEN** the request allows 16,000 output tokens

### Requirement: Every started model execution is auditable

Once the S2-14 execution service is integrated, the system SHALL record each started triage model execution with its document, safe steps, outcome, duration, model, token usage and estimated total cost across its calls. It SHALL not place the PDF or full document text in the execution record. An invalid-output retry SHALL be part of the same auditable execution rather than an unrecorded second run.

#### Scenario: Successful run accounting

- **WHEN** a PDF is classified after model and customer-tool calls
- **THEN** its execution records the document ID, allowed steps, result, elapsed time, model, summed input/output tokens and estimated cost

#### Scenario: Retry accounting

- **WHEN** an invalid model result causes the one permitted retry
- **THEN** both calls contribute to the same execution's token and cost totals

### Requirement: Private data and contract fidelity

The system MUST keep the Anthropic key on the server. Logs, errors and AI execution steps MUST NOT contain PDF bytes, full document text, credentials, raw model responses or personal document details. Operational diagnostics SHALL use only fixed failure codes, safe technical identifiers and durations when available, and MUST NOT turn a storage failure into a successful response. List responses MUST contain only the specified metadata and MUST NOT contain PDF bytes, full document text or raw model responses. The system SHALL validate request and response contracts and describe the four operations and their status codes in the generated OpenAPI document.

#### Scenario: Redacted diagnostic paths

- **WHEN** an upload, tool call, refusal or storage read fails, a terminal JSON result is invalid, or an invalid document ID is requested
- **THEN** logs and Problem Details include only safe diagnostic fields and no key, PDF text, raw model response, exception stack or untrusted ID path

#### Scenario: Storage failure remains a failure

- **WHEN** saving a terminal failure or result fails
- **THEN** the API does not report a successful triage and operational diagnostics contain a fixed safe failure code without the storage exception message

#### Scenario: Safe execution steps

- **WHEN** a triage records reading, customer queries and a conclusion
- **THEN** execution steps hold bounded summaries rather than PDF excerpts, contact details or the original file

#### Scenario: Published contract matches behavior

- **WHEN** the generated OpenAPI contract is inspected
- **THEN** it documents upload, list, detail and file responses, role errors, validation limits, and 201, 400, 401, 403, 404, 413, 415 and 503 statuses as implemented

#### Scenario: Provider failures keep a safe category

- **WHEN** the model provider rejects or fails a call because of the key, permission, an unknown model, a rate limit, a timeout, a connection failure, an invalid request or a server error
- **THEN** the PDF is stored as `failed` with 201, and the operational log carries only a fixed failure code, the provider category, the HTTP status when there is one, the provider request ID when there is one and the duration, with no provider message, file name, CNPJ or document text
