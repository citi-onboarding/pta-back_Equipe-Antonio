## MODIFIED Requirements

### Requirement: Authorized listing

`GET /api/v1/document-triage?page=` SHALL return `{items:[{id,fileName,createdAt,status,documentType,customer}],page,totalPages}`. The default page is 1, pages contain at most 20 entries, and entries are sorted by newest creation time then ID descending. An empty result has `items: []` and `totalPages: 0`. Only non-expired or purged terminal records within the reader's scope SHALL be counted and returned. Purged records SHALL show filename `apagado`.

#### Scenario: Seller list and manager list

- **WHEN** a SELLER and a MANAGER list triages containing uploads by two sellers, including a purged terminal record
- **THEN** the SELLER receives only their own non-expired or purged terminal rows and the MANAGER receives all such rows, with `apagado` for the purged filename

#### Scenario: Pagination and empty page

- **WHEN** an authorized user asks for the default page or a page past the last available one
- **THEN** the result uses page 1 by default, at most 20 newest entries per page, and an empty `items` array past the end

#### Scenario: Invalid page

- **WHEN** an authorized user requests page zero, a fraction or a non-numeric page
- **THEN** the system responds with 400 Problem Details

### Requirement: Authorized detail and PDF download

`GET /api/v1/document-triage/:id` SHALL return the permitted triage's result and steps for non-expired or purged terminal records. `GET /api/v1/document-triage/:id/file` SHALL return the original PDF before its deadline as an attachment with `Content-Type: application/pdf` and a safe `Content-Disposition` filename. The same owner/manager restrictions SHALL apply to both operations. An authorized purged file request SHALL return 410 Problem Details with detail `O arquivo foi apagado depois de 90 dias`.

#### Scenario: Uploader reads and downloads

- **WHEN** the uploader requests the detail and file of a non-expired triage
- **THEN** the detail includes the result and steps, and the file response contains the original bytes as a PDF attachment

#### Scenario: Manager reads another uploader's triage

- **WHEN** a MANAGER requests a non-expired or purged triage uploaded by a SELLER
- **THEN** the MANAGER can read its detail; the non-expired PDF downloads and the purged PDF returns the prescribed 410

#### Scenario: Seller requests another seller's triage

- **WHEN** a SELLER requests another seller's detail or file by ID
- **THEN** each operation responds with 404 Problem Details without disclosing whether the ID exists

#### Scenario: Missing ID

- **WHEN** an authorized user requests an ID that does not exist
- **THEN** detail and file each respond with 404 Problem Details

### Requirement: Expired records are inaccessible until purged

A PDF SHALL become inaccessible when the current instant reaches `delete_after`, even if the daily physical purge has not run. An expired triage awaiting purge SHALL remain absent from list totals and inaccessible through detail and file operations. After purge, its terminal triage history SHALL reappear in authorized list/detail reads with filename `apagado`, while its file endpoint returns 410 Problem Details with detail `O arquivo foi apagado depois de 90 dias`.

#### Scenario: Just before expiry

- **WHEN** the uploader reads a triage immediately before `delete_after`
- **THEN** its non-expired list, detail and file operations remain available

#### Scenario: At expiry before purge

- **WHEN** the uploader or MANAGER lists, reads or downloads a triage at or after `delete_after` but before physical purge
- **THEN** it is absent from the list and its detail and file respond with 404 Problem Details without returning PDF bytes

#### Scenario: After purge

- **WHEN** the uploader or MANAGER lists, reads or downloads a purged terminal triage
- **THEN** list and detail show filename `apagado` and preserve the prior result and steps, while file returns 410 Problem Details with the prescribed detail

#### Scenario: Order draft from a purged PDF

- **WHEN** the uploader requests an order draft from a purged order triage
- **THEN** the response is 410 Problem Details with detail `O arquivo foi apagado depois de 90 dias`, no AI reading starts and the import reservation is released
