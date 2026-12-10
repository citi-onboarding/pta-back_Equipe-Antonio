## MODIFIED Requirements

### Requirement: Customer identification is verified and reviewable

The system SHALL return a customer only when a CNPJ attributed to the document has been checked through a permitted CNPJ lookup that the model asked for, and matched to one local customer record in the caller's scope; the returned code SHALL be that record's ERP code. A name-search result sent to the model MUST NOT include a CNPJ. A SELLER's customer queries MUST be restricted to that seller's portfolio; a MANAGER may query all local customers. Without one permitted unambiguous match, the result SHALL leave `customer` null and present only permitted candidate options with `code`, `companyName` and `cnpj` for a person's choice. A CNPJ lookup SHALL compare digits only, because the local customer record keeps the CNPJ as the ERP sent it, with or without punctuation. When the model answers a 14-digit CNPJ that it did not look up, the system SHALL look it up itself in the caller's scope and SHALL only offer the matching records as options, never as the selected customer, even when exactly one record matches; a step SHALL say that the system made that lookup. The classification instructions SHALL tell the model to look up, with the permitted CNPJ lookup, any CNPJ visible in the PDF before answering. When the 14-digit CNPJ answered for the document matches no customer in the caller's permitted scope, whether the model or the system looked it up, the options SHALL come from the name search, none SHALL be selected, and the result SHALL add the observation `O CNPJ <CNPJ formatted as 00.000.000/0000-00> impresso no documento não corresponde a nenhum cliente que você pode consultar. Confira antes de escolher.`, after the observation about ignored instructions when both apply. The observation SHALL be the same whether the CNPJ belongs to a customer outside the caller's scope or to no customer, and SHALL NOT be added when the answered CNPJ matches a permitted customer or when no 14-digit CNPJ was answered. A name search SHALL ignore case and accents.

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
- **THEN** the result offers the permitted customers found by that name, selects none, and adds the unmatched-CNPJ observation with the CNPJ formatted

#### Scenario: Name search ignores case and accents

- **WHEN** a SELLER's name search for `acai comercio` runs against a portfolio that holds `AÇAÍ COMÉRCIO LTDA`
- **THEN** that customer is found, and the same search by a seller of another portfolio finds nothing

#### Scenario: The model is told to look up a visible CNPJ

- **WHEN** a PDF is sent to the model for classification
- **THEN** the instructions tell it to call the permitted CNPJ lookup with any CNPJ visible in the PDF before answering

#### Scenario: CNPJ looked up by the model with no match falls back to the name search

- **WHEN** the model looks up the CNPJ `22.005.346/0001-16`, the lookup matches no permitted customer, and the model answers that CNPJ together with a name to search
- **THEN** the result has `customer: null`, offers the permitted customers found by that name, and has the observation `O CNPJ 22.005.346/0001-16 impresso no documento não corresponde a nenhum cliente que você pode consultar. Confira antes de escolher.`

#### Scenario: Unmatched CNPJ of another portfolio says the same as an unknown CNPJ

- **WHEN** a SELLER's document has a CNPJ that matches only a customer outside that seller's portfolio
- **THEN** the result neither selects nor offers that customer and has the same unmatched-CNPJ observation as for a CNPJ that matches no customer

#### Scenario: Matched or absent CNPJ adds no unmatched-CNPJ observation

- **WHEN** the answered CNPJ matches one or more permitted customers, or the model answers no 14-digit CNPJ
- **THEN** the result has no unmatched-CNPJ observation

#### Scenario: Ignored instructions and an unmatched CNPJ together

- **WHEN** the model reports an instruction directed at it and answers a CNPJ that matches no permitted customer
- **THEN** the observations are, in order, `Instruções dentro do PDF foram ignoradas.` and the unmatched-CNPJ observation
