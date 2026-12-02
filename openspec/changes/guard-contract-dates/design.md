## Context

The database accepts any nonnegative integer for notice days. PostgreSQL dates extend beyond the four-digit API representation, while JavaScript date arithmetic can overflow. See proposal.md.

## Goals / Non-Goals

**Goals:** Keep all stored deadlines representable and reject invalid imports before writes.

**Non-Goals:** Change business notice rules or expose new API fields.

## Decisions

Add a new database check for the representable range and validate the same invariant during import. Avoid an arbitrary notice-day cap in storage; limit the result instead. Keep the existing stricter import limit. Existing migrations remain untouched.

## Risks / Trade-offs

Existing invalid rows prevent migration; identify and correct them before deployment without logging their contents. PostgreSQL date subtraction must avoid integer overflow and be verified with integration tests.

## Migration Plan

Preflight existing data, apply the additive constraint, then deploy. Roll back with a forward migration removing the constraint if needed.
