## Why

A manual run of the triage with the real model (Sonnet 5.5, effort `low`, synthetic PDFs, 2026-12-09) showed two weaknesses in customer identification (task S3-35, extension decided by Kaio on 2026-12-09, D6 and D7):

- The model answered a CNPJ printed in the PDF without looking it up in 5 of 8 documents (6 of 8 in the portal). By the current rule, an unlooked-up CNPJ is only offered as an option, so a person has to pick a customer the model could have confirmed. A local experiment that told the model to look up a visible CNPJ before answering got 8 lookups in 8 documents.
- When the CNPJ read from the document matches no customer the person may query (a wrong digit, a customer of another portfolio, a company outside the ERP), the result says nothing about it. When the model itself looked the CNPJ up and found nothing, the result even has no option at all, because the name-search fallback only applies to a CNPJ the model did not look up.

## What Changes

- The classification request tells the model to look up, with the permitted CNPJ lookup, any CNPJ visible in the PDF before answering (D6).
- When the 14-digit CNPJ answered for a document matches no customer in the caller's permitted scope, whether the model or the server looked it up, the result:
  - adds the observation `O CNPJ <CNPJ formatted as 00.000.000/0000-00> impresso no documento não corresponde a nenhum cliente que você pode consultar. Confira antes de escolher.` (D7);
  - offers, never selected, the permitted customers found by the name search, as already happens for a CNPJ the model did not look up.
- The observation is the same whether the CNPJ belongs to a customer outside the seller's portfolio or to no customer at all, so it reveals nothing about other portfolios.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `document-triage`: the requirement "Customer identification is verified and reviewable" (defined by the unarchived change `add-document-triage`) gains the lookup instruction, the unmatched-CNPJ observation and the name-search fallback after a lookup by the model that matches nothing.

## Impact

- **Code:** the classification instructions in `src/shared/ai/claude-document-analyzer.ts`; the customer resolution of the triage result in `src/modules/document-triage/document-triage.service.ts`; tests in `src/shared/ai/claude-document-analyzer.test.ts` and `src/app/document-triage-analysis.test.ts`.
- **API:** no contract change. `observations` is already an array of strings, and the portal already lists it. `openapi.json` is unchanged.
- **Database:** no migration. The observation is stored inside the existing `result` JSON.
- **Business:** fewer clicks to confirm a customer the model checked; a visible warning before a person picks an option for a CNPJ that did not match.
- **Cost:** about one more model turn when a CNPJ is visible. Measured in the portal on 2026-12-09: classification with a lookup cost US$ 0.0122 to 0.0127 against US$ 0.0095 to 0.0100 without one, and 3.4 to 5.7 s against 2.3 to 3.2 s.
- **Security:** the observation repeats only the CNPJ read from the document the person uploaded. It is not logged. The selection rule is unchanged: only a CNPJ the model looked up and that matches exactly one permitted customer is selected.
- **Observability:** no change.
- **Documentation:** `docs/changes/look-up-document-cnpj.md` at close.

## Out of scope

- Selecting automatically a customer from a CNPJ the model did not look up (ADR-0015 keeps it as an option).
- Validating CNPJ check digits.
- The order and contract extraction prompts.
- The portal (no change needed to show the observation).
