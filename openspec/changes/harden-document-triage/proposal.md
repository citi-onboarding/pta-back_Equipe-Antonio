## Why

A restarted server can leave triage documents processing and reserve model budget indefinitely. Triage also parses PDFs while disabled and can misreport an internal result-schema failure as a normal analysis failure.

## What Changes

- Recover abandoned executions and their processing documents on the next budget check while preserving recorded cost and steps.
- Return a generic 500 when the server builds a result that fails its schema and log only the document ID and schema paths.
- Discard bounded uploads without parsing or storing PDFs while triage is unavailable.
- Publish the 500 and disabled-upload behavior in the OpenAPI contract and record the operational response in D74.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `ai-agent-governance`: recover abandoned execution reservations atomically with budget decisions and keep active executions protected.
- `document-triage`: expose interrupted analysis as failed, distinguish schema faults from ordinary model failures, and discard the body when analysis is unavailable.

Both capabilities are defined by the active, merged changes `govern-ai-agent-runs` and `add-document-triage`. Archive those changes before applying this delta to the canonical specs.

## Impact

- API: the existing 500 response documents a result-schema fault, and a disabled upload within the body limit receives 503.
- Database: existing execution, step and document rows only. No migration.
- Security: preserve role checks, human confirmation, and safe logs. The disabled upload does not pass through PDF parsing, buffering or storage.
- Operations: retain recorded provider usage and document the recovery and diagnostic behavior.
- Out of scope: enabling triage in production, deletion (S3-15), metrics (F31), tool changes or new analysis capabilities.
