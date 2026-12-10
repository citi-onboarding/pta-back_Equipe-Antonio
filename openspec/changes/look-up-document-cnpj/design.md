## Context

The classification of a triage document ends in `document-triage.service.ts`, which resolves the customer from the model's answer (`customerCnpj`, `customerSearch`) and from the lookups the model asked for (`observedCnpjLookups`, `observedNameCandidates`). ADR-0015 fixes the selection rule: a customer is selected only when the model looked the CNPJ up and exactly one permitted customer matches it. Today, when the model looked a 14-digit CNPJ up and nothing matched, the name-search fallback is skipped (`!hasObservedCnpjLookup && options.length === 0`), so the result has no option, and no result says that a CNPJ read from the document matched nothing.

The classification instructions live in `src/shared/ai/claude-document-analyzer.ts` (`instructions`). They allow the CNPJ lookup but do not ask for it.

## Goals / Non-Goals

**Goals:**

- Ask the model to look up any visible CNPJ before answering (D6).
- Warn, and still offer name-search options, when the answered 14-digit CNPJ matches no permitted customer (D7).

**Non-Goals:**

- Changing the selection rule of ADR-0015.
- Validating CNPJ check digits, or changing the order and contract extraction prompts.
- Any API, schema, migration or portal change.

## Decisions

1. **Instruction text.** Add to the classification instructions: `When a CNPJ is visible in the PDF, call findCustomerByCnpj with it before answering.` The local experiment of 2026-12-09 used this exact sentence and got a lookup in 8 of 8 synthetic PDFs. Alternative rejected: forcing the tool with `tool_choice`, which would also force a lookup on a PDF without a CNPJ and would not fit the structured-output turn.
2. **Where the warning is computed.** In the service, from the server's own lookup of the answered CNPJ, not from the model: `cnpjMatches` holds the permitted records that match the 14 answered digits. The warning is added when the answered CNPJ has 14 digits and `cnpjMatches` is empty. It is deterministic and does not depend on the model reporting a mismatch.
3. **Fallback after a lookup by the model.** The name-search fallback runs whenever `cnpjMatches` is empty, whoever looked the CNPJ up. The selected customer is computed from `cnpjMatches` only (`hasObservedCnpjLookup && cnpjMatches.length === 1`), never from the name-search options. Without this, a single name-search result after a failed CNPJ lookup by the model would become the selected customer.
4. **Text and privacy.** The observation repeats the CNPJ read from the document, formatted `00.000.000/0000-00`, and says only that it matches no customer the person may query. A CNPJ of another portfolio gets the same text as an unknown one, so a SELLER learns nothing about other portfolios. The observation follows `Instruções dentro do PDF foram ignoradas.` when both apply. Nothing new is logged.

## Risks / Trade-offs

- [One more model turn when a CNPJ is visible] → measured on 2026-12-09 at about US$ 0.002 to 0.003 and 1 to 2.5 s more per classification with Sonnet 5.5 `low`; within the 60 s triage target.
- [The model may still skip the lookup] → the existing server lookup and the option-only rule stay, and the warning does not depend on the model's lookup.
- [A wrong digit is shown back to the person] → it is the person's own document; the observation is not logged.

## Migration Plan

No migration. Results stored before the change keep their observations; the change applies to new classifications only.

## Open Questions

None. D6 and D7 were decided by Kaio on 2026-12-09, with the observation text above.
