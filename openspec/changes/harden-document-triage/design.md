## Context

The baseline is `origin/develop` at `3fc2ac4`. ADR-0016 admits spend under a PostgreSQL advisory transaction lock, but an earlier pre-storage budget check can stop admission entirely. The analyzer can issue four calls per attempt and governance can repeat an attempt after invalid structured output. Each call can be configured for up to 300 seconds. Start time alone cannot identify a dead execution at ten minutes. The triage service already has a `safeParse` wrapper, but its classified branch catches the fixed error as a customer lookup failure. The upload already declares a generic OpenAPI 500 and parses the PDF before discovering that the service is unavailable.

## Goals / Non-Goals

**Goals:** reclaim a stranded reservation safely across processes, keep PostgreSQL and module boundaries intact, and make internal faults and disabled uploads distinguishable at the HTTP boundary.

**Non-goals:** change the model retry policy or timeouts, write business entities from AI output, enable triage, remove PDFs or add metrics.

## Decisions

1. Use a named ten-minute cutoff on the last durable progress, falling back to the run start if it has no steps. Persist a bounded safe activity step before each paid call, including calls in a retry, through the existing run recorder. Use database time and serialize recovery with activity and finishing on the run row. Recheck status and progress after acquiring the row lock. Guard writes if recovery won so a resumed worker cannot replace terminal state. Give each model call a short-lived authorization based on its activity write and check freshness immediately before invoking the provider.
2. Apply recovery in both budget checks under the existing admission lock. The pre-storage check prevents a saturated ledger from skipping recovery. The definitive check repeats recovery in the same transaction as the reservation and execution insert. Keep the shared run repository free of triage business logic by injecting the document-recovery callback from app composition. The triage repository updates only processing documents via the passed transaction. A classified, unreadable, failed or missing document is not written. Normal document completion is conditional on the document still being processing, so a late worker cannot overwrite the interruption.
3. Use the same validation and fail-safe persistence for results assembled by the service and for the router branch that records a structurally unreadable PDF. Validate independently from provider output and local customer-lookup failures. Keep the existing one retry and ordinary 201 failures. For internal schema faults, persist a safe failed document and log only the trusted ID and whitelisted schema path segments and indices. Use fixed RFC 9457 Problem Details and leave `sendValidated` in place at the HTTP boundary.
4. When the service is unavailable, drain the raw request before answering and apply a hard cap to the entire HTTP body, using 10,000,000 bytes plus 64 KiB of multipart overhead (10,065,536 bytes). Preserve authorization and the global request limiter. Skip any earlier JSON buffering for this disabled upload path. At overflow, send 413 and close the connection after the response, handling invalid/aborted streams cleanly. Keep the enabled multipart and per-user limits in their existing path.
5. Update the existing POST 413, 500 and 503 descriptions and regenerate OpenAPI. Describe the log, recovery and 503 in D74. Document how this recovery policy extends ADR-0016. Keep the accepted historical record intact.

## Risks / Trade-offs

- A late, already paid response can arrive after genuine abandonment. Preserve measured usage and accept validated late usage in the abandoned run without changing the terminal outcome. If the worker receives a response it cannot account for, retain the minimum conservative hold required by the existing uncounted-usage rule. No hold is restored solely because the worker resumes. Make the provider dispatch check a synchronous continuation of the authorization so asynchronous suspension after recording progress cannot use expired authorization. The provider does not offer an atomic fence shared with the database.
- An interrupted request may have been billed for a response the process never received. The run retains usage already recorded, so the application total remains an accounting estimate.
- Budget checks now share a short lock with recovery. Keep both paths bounded to database work and keep provider operations outside the transaction.
- The router must consume the bounded body before sending 503 because early replies have reset large uploads. Exercise overflow without a Content-Length and verify the rejection reaches the client.
- S3-03 and S3-04 must inherit admission and recovery through the same governance. S3-15 can remove a document independently, so cleanup tolerates missing rows.

## Migration Plan

Deploy the application without a database migration and keep the production switch under Antonio's control. Rolling back restores previous admission behavior. Terminal rows written by this change remain valid records and their recorded spending remains counted.
