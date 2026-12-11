## Why

An ERP order POST that answers 429 with a long `Retry-After` becomes SEND_ERROR, but a manual retry is currently allowed after the portal's fixed 30-second wait. S3-38-A3 requires the advertised wait to apply to manual retries too, so users do not repeat the POST while the ERP has asked them to wait.

## What Changes

- Preserve a valid ERP POST `Retry-After` on the order when a 429 closes a delivery attempt, for at most 24 hours (D1 of Antonio, 2026-12-11); require the later of that deadline and the existing 30-second safety wait before another manual retry.
- Return 409 `order-being-sent` with the remaining `Retry-After` (and, past one minute, the minutes left in the detail) and no ERP call during the wait, including across instances and process restarts.
- Apply the same wait to returning SEND_ERROR to DRAFT, which would otherwise permit a fresh submit before the ERP deadline.
- Keep at most one POST per attempt, the stable idempotency key, and reconciliation before any repeated POST.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `order-delivery`: a valid ERP 429 wait extends the manual retry and return-to-draft eligibility window.

## Impact

**API:** the existing 409 problem type and `Retry-After` header apply for longer than 30 seconds when the ERP advertises it. **Database:** an additive nullable timestamp on orders persists the wait, with migration and rollback by retaining the harmless column. **Security:** no change to seller authorization or ERP key handling. **Observability:** existing fixed-field ERP failure logs remain; no response body or key is logged. **Documentation:** order-delivery OpenSpec, the active return-to-draft delta, API contract, ADR and change summary are updated. No new dependency; A1, A2 and A4 are out of scope.
