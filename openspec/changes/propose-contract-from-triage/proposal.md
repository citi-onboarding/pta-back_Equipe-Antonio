## Why

The manager currently copies contract terms from PDFs by hand. A wrong date can miss the notice window; US-020 requires a sourced proposal that becomes a contract only after human correction and confirmation.

## What Changes

- Add a manager-only, evidence-backed contract proposal flow for an already classified contract PDF: request, read, confirm and discard.
- Validate structured AI output, calculate month-based end dates in server code, preserve absent fields as empty, and use existing AI admission and audit limits.
- Save confirmed terms and the proposal decision atomically; reject duplicate confirmation and reject the legacy import once a screen-confirmed contract exists.
- Enforce evidence retention by proposal status: `pending` and `discarded` excerpts expire with the source triage PDF (90 days, hidden on read and cleared by a repository purge ready for S3-15); late confirmation after source expiry clears `evidence` to `NULL` atomically; `confirmed` proposals decided within 90 days keep excerpts on the contract retention horizon (validity + 5 years after `ends_on`), while minimal decision metadata is always kept.
- Add `renewed_automatically` to contract situations after the recorded end date when auto-renewal is enabled.
- Generate OpenAPI for the new routes and situation value; add an additive table migration and an ADR.

## Capabilities

### New Capabilities

- `contract-proposals`: Evidence-backed extraction and manager-controlled contract creation.

### Modified Capabilities

- `contract-deadlines`: Show the renewed-automatically situation and protect manager-confirmed contracts from operator import.

## Impact

- Business: managers review every extracted field and source excerpt before a contract can affect notice deadlines.
- Security: MANAGER authorization on every proposal route; PDF content remains untrusted; no proposal or contract is written on an analysis failure.
- API: four proposal operations and one additional situation enum value. The portal's contract-list parser will be updated in a sibling web change before the API change is merged.
- Database: additive `contract_proposals` table with decision metadata and evidence JSON. The existing `contracts` table remains intact.
- Observability: AI usage and failures use existing safe audit events; raw PDFs and excerpts are never logged.
- Documentation: generated OpenAPI, change summary and ADR. No new model provider or key is introduced.
- Non-goals: proposal UI (S3-07), renewal alerts (S3-09), editing saved contracts, S3-03 order extraction and paid-model evaluation without Antonio's approval.
