# International transfer of personal data

- **Status:** draft for review by Antonio (`AntonioNetoG`). Not legal advice: the
  open points in [section 7](#7-open-decisions) need a decision from DistriLux
  and, where marked, a lawyer.
- **Last checked:** 2026-12-08 (S3-03 `order_extraction` transfer and 90-day retention of `order_import_lines.printed_text`; S3-04 `contract_extraction` transfer and `contract_proposals.evidence` retention); 2026-12-06 (inventory states and supply contract retention); 2026-12-01 before that. Provider/legal sources were checked on
  2026-11-30; the S2-13 implementation state below was checked on its feature
  branch on 2026-12-01.
- **Decision record:** [ADR-0010](../adr/0010-international-data-transfer-record.md).

## 1. Summary

Every service that stores or processes DistriLux data outside the ERP runs
outside Brazil: the database (Supabase, `us-east-1`), the API (Railway, United
States), the portal (Vercel) and, from Sprint 2, the AI model (Anthropic API).
Sending personal data to them is an international transfer under LGPD art. 5,
XV, and art. 33 allows it only in the cases it lists.

The four providers publish data processing addenda that rely on the European
Union standard contractual clauses. None of them mentions the LGPD, the ANPD or
the Brazilian standard clauses of Resolution CD/ANPD 19/2024 (checked on
2026-11-30, [section 4](#4-processors-and-countries)). This document does not
decide the legal basis for the transfer. It records the facts, what already
protects the data, and what is missing.

## 2. Personal data inventory

DistriLux is the controller. "Today" means the code on `develop` on 2026-11-30;
"planned" means a Sprint 2 task that is not merged yet or, for the supply
contracts, real data that reaches the database only with the production import.
"Feature branch" is code under review, not a deployed or legally authorized
data flow.

| Data                                                                                    | Data subjects                                                                                                             | Where it is stored or processed                                                                                                                                                                                                                  | Purpose                                                                                   | Retention                                                                                                                                                                                                                                                                                                                                                                                                      | State                                        |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Email, password hash (scrypt), role, seller code                                        | DistriLux staff with portal accounts                                                                                      | `users` table (Supabase); API (Railway)                                                                                                                                                                                                          | Sign-in and role checks                                                                   | While the account exists. There is no account removal flow yet (F29).                                                                                                                                                                                                                                                                                                                                          | Today                                        |
| Session token digest and expiry                                                         | Same                                                                                                                      | `sessions` table; API                                                                                                                                                                                                                            | Keep a user signed in                                                                     | Expires after `SESSION_TTL_HOURS` (default 2). Expired rows are not purged; sign-out deletes the row.                                                                                                                                                                                                                                                                                                          | Today                                        |
| SHA-256 digests of the email and the IP address                                         | Anyone who tries to sign in                                                                                               | `login_attempts` table; API                                                                                                                                                                                                                      | Throttle repeated sign-in attempts (ADR-0002)                                             | Cleared on a successful sign-in; otherwise not purged. An unsalted digest of an IP address can be reversed by brute force.                                                                                                                                                                                                                                                                                     | Today                                        |
| Seller code and portfolio changes                                                       | Sellers                                                                                                                   | `customers.seller_code`, `customer_seller_changes`; API                                                                                                                                                                                          | Restrict each seller to their portfolio (ADR-0004, ADR-0007)                              | Kept with the customer record                                                                                                                                                                                                                                                                                                                                                                                  | Today                                        |
| Company name, CNPJ, city                                                                | Customers; a person when the customer is a sole proprietor whose company name carries their name                          | `customers` table; API                                                                                                                                                                                                                           | Customer search, credit and dashboard                                                     | Copied from the ERP on every synchronization                                                                                                                                                                                                                                                                                                                                                                   | Today                                        |
| Supply contracts: number, customer code, dates, notice, payment terms, minimum volume   | Customers; a person when the customer is a sole proprietor whose company name carries their name                          | `contracts` table (Supabase), loaded by `pnpm import:contracts` (the `contracts` step of the production guide); API, full contract list for managers; deadline notices for managers and sellers in their current portfolio (S3-09)               | Notice deadlines and contract situation (RN-11, US-021, US-022)                           | While the contract is in force and for 5 years after it ends (`endsOn`), then deleted (Antonio, 2026-12-06). No automatic deletion yet: a manual purge or a later task                                                                                                                                                                                                                                         | In production since 2026-12-06 (6 contracts) |
| Order history with seller names                                                         | Sellers (5 people, 11 spellings)                                                                                          | Spreadsheets in `analysis/data/` (outside Git; to be deleted now that the load is done); history tables (S2-10) in the production database                                                                                                       | Sales history since 2025                                                                  | Not defined                                                                                                                                                                                                                                                                                                                                                                                                    | In production since 2026-12-06               |
| Accounts from the DistriLux spreadsheets                                                | DistriLux staff                                                                                                           | `users` table in the production database (S2-01)                                                                                                                                                                                                 | Real sign-in accounts                                                                     | While the account exists                                                                                                                                                                                                                                                                                                                                                                                       | In production since 2026-12-06               |
| Uploaded PDF documents                                                                  | Any person named in a document: name, phone, email                                                                        | `triage_documents` in Postgres (`bytea`); planned Anthropic API transfer (S2-13)                                                                                                                                                                 | Classify orders and contracts and identify the customer                                   | Reads stop at `delete_after` (upload + 90 days); physical deletion is Sprint 3. Anthropic's stated default API retention is 30 days, pending controller acceptance.                                                                                                                                                                                                                                            | Feature branch                               |
| Printed order lines read from a PDF (S3-03)                                             | Any person named in a line                                                                                                | `order_import_lines` in Postgres; on `order_extraction`, the PDF bytes (without the file name) and the active catalog items returned by `searchCatalog` (code, description and unit, without prices) are sent to the Anthropic API a second time | Build a draft order and let a person check it                                             | `order_import_lines.printed_text` shares the source PDF's 90-day deadline (`triage_documents.delete_after`): hidden as `null` on read once `delete_after` passes or the PDF row is gone, and cleared to `NULL` in Postgres by the daily triage purge routine (S3-15), while product code, quantity, unit, printed price and status stay with the order (D9, Antonio, 2026-12-08)                               | Feature branch                               |
| Contract proposal terms, bounded PDF source excerpts (`evidence`) and decision metadata | Customers (including sole proprietors) and any person named in extracted clauses; managers who create or decide proposals | `contract_proposals` table (Supabase), manager-only API access; contract PDF bytes re-sent to Anthropic API without file name (`contract_extraction`)                                                                                            | Extract provisional contract terms with excerpts for manager confirmation (US-020, RN-10) | `pending` and `discarded` excerpts expire with the source PDF (90 days, `triage_documents.delete_after`), hidden on read at expiry and cleared to `NULL` by S3-15 (`purgeExpiredEvidence`); late confirmation clears `evidence` to `NULL` atomically; `confirmed` proposals decided within 90 days follow contract retention (validity + 5 years after `ends_on`); minimal decision metadata stays permanently | Feature branch (S3-04)                       |
| Churn risk scores per customer; "contact made" marks with the staff user id and time    | Customers (a person when the customer is a sole proprietor); DistriLux staff who record a contact                         | `churn_scores` and `churn_contacts` tables (Supabase); API (Railway), read by sellers (own portfolio) and managers                                                                                                                               | List customers at churn risk and record the follow-up (US-027)                            | Not defined                                                                                                                                                                                                                                                                                                                                                                                                    | Feature branch                               |
| IP address in request logs                                                              | Portal visitors                                                                                                           | Vercel, as controller of its service-generated data                                                                                                                                                                                              | Hosting the portal                                                                        | Defined by Vercel                                                                                                                                                                                                                                                                                                                                                                                              | Today                                        |

What is **not** collected:

- **Customer contacts.** The ERP customer contract has no email, phone or contact
  person (`Cliente` schema of the ERP OpenAPI, checked on 2026-11-30, and
  `customerSchema` in `src/shared/erp/erp-client.ts`). ADR-0005 mentions
  "customer contacts copied from the ERP"; the current contract does not carry
  them.
- **Personal data in the API logs.** The request log keeps only the request id,
  method, path without the query string, and status code (`src/app/create-app.ts`).
  Credentials, cookies and tokens are redacted (`src/shared/logging/logger.ts`).

Not assessed here: the mobile app's own services (Expo) and the Railway
platform's edge logs.

## 3. Data flows

```text
Portal (browser) ── HTTPS ──► API on Railway (US) ── TLS ──► Postgres on Supabase (us-east-1)
Mobile app ──────── HTTPS ──►        │
                                     ├── HTTPS ──► DistriLux ERP (pta-erp-api.onrender.com)
                                     └── HTTPS ──► Anthropic API (S2-13, planned)
Portal static files ◄── Vercel
```

The browser and the app never call the ERP, the database or the AI model
directly (RN-14).

## 4. Processors and countries

| Provider  | Role in the system                                                                             | Location stated by the provider                                                                                                                                                                                                     | Data processing addendum (DPA)                                                                                                                                                                                     | LGPD, ANPD or Brazilian clauses |
| --------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| Supabase  | Database (homologation and production)                                                         | The database stays in the selected region (`us-east-1`). Account, support, usage and content-delivery data are processed outside it. Supabase Pte. Ltd. (Singapore) is the primary processor; Supabase, Inc. (US) provides support. | Version of 2026-08-01. Forms part of the Terms of Service, so accepting the terms has the effect of signing the EU clauses. EU SCCs (modules 2 and 3), UK and Swiss addenda, and a clause for other jurisdictions. | Not mentioned                   |
| Railway   | API container                                                                                  | "Primary processing operations take place in the United States", on Google Cloud Platform.                                                                                                                                          | No date on the page. Binding only after the customer completes and submits a DocuSign form. Data Privacy Framework or EU SCCs (modules 1 to 3), UK and Swiss addenda.                                              | Not mentioned                   |
| Vercel    | Portal (static files)                                                                          | Transfers "to and in the United States and anywhere else in the world".                                                                                                                                                             | Updated 2026-03-17, effective 2026-03-31. Applies to customers "on Enterprise and Pro plans"; the portal runs on Hobby. Vercel is the controller of service-generated data, which includes IP addresses.           | Not mentioned                   |
| Anthropic | AI model for document triage (S2-13), order extraction (S3-03) and contract extraction (S3-04) | Anthropic, PBC (US) for customers outside the EEA, Switzerland and the UK.                                                                                                                                                          | Effective 2025-02-24, incorporated by reference in the Commercial Terms (effective 2025-06-17). EU SCCs (modules 2 and 3), UK and Swiss addenda. Anthropic may not train models on customer inputs and outputs.    | Not mentioned                   |

The subprocessor lists are linked in [section 8](#8-sources).

## 5. What the rules require

**LGPD (Lei 13.709/2018), text checked on planalto.gov.br on 2026-11-30.**

- Art. 5, XV defines international transfer as the "transferência de dados
  pessoais para país estrangeiro ou organismo internacional do qual o país seja
  membro".
- Art. 33 allows it only in the listed cases. The ones that could apply here:
  - I: a country with an adequate level of protection, recognized by the ANPD;
  - II: guarantees offered and proven by the controller, through specific
    contractual clauses, standard contractual clauses, global corporate rules,
    or seals, certificates and codes of conduct;
  - VIII: the data subject's "consentimento específico e em destaque", with
    prior information about the international character of the operation;
  - IX: when necessary for the cases of art. 7, II (legal obligation), V
    (performance of a contract to which the data subject is a party) or VI
    (exercise of rights in proceedings).
- Art. 36: changes to the art. 33, II guarantees must be reported to the ANPD.
- Art. 37: controller and processor keep a record of their processing
  operations.

**Resolution CD/ANPD 19/2024 (published in the DOU on 2024-08-23, corrected on
2025-08-18), text checked on gov.br on 2026-11-30.**

- Art. 3 defines the exporter and the importer as any "agente de tratamento",
  so a processor such as a hosting provider can be the importer.
- Art. 16: the standard clauses are valid only when adopted "integral e sem
  alteração", in a contract between exporter and importer.
- Art. 2, sole paragraph: agents had 12 months from publication to incorporate
  the standard clauses into their contracts. This review did not check whether
  a later act changed that period.
- Art. 17, § 2: the controller must publish on its website a document in
  Portuguese, in plain language, with at least the form, duration and purpose
  of the transfer and the destination country. § 3 allows it in a dedicated
  page or inside the privacy policy.
- Art. 18: the ANPD may recognize foreign standard clauses, such as the EU SCCs,
  as equivalent. The regulation text lists no recognized equivalence, and this
  review found none.
- No adequacy decision for the United States was found in the regulation text.

## 6. What already protects the data

- The API is the only database client; the Supabase Data API is disabled and
  Enforce SSL is on in the homologation project (ADR-0005; deploy log of
  2026-11-30).
- Passwords are stored as salted scrypt hashes; sessions are stored as token
  digests, expire after two hours by default, and are revoked on sign-out
  (ADR-0001).
- Sign-in throttling stores digests, never the raw email or IP address
  (ADR-0002).
- Sellers see only their own portfolio, enforced on the server (ADR-0007).
- API logs carry no request body, query string, credential or personal data
  (`AGENTS.md`; `src/app/create-app.ts`).
- The ERP and AI keys stay on the server (RN-14).
- Planned for S2-13: the PDF never goes to logs, errors or the AI run record,
  only the uploader and the MANAGER can download it, and it has a 90-day
  deletion date.
- On the S2-13 feature branch, `triage_documents` stores bounded PDF bytes and
  SHA-256, and list/detail/file queries filter by role, owner, expiry and
  terminal status. The Claude adapter has only read-only local customer tools.
  The production app has no S2-14 governance composition yet, so readable
  PDFs are not sent to Anthropic by this branch. Tests use synthetic PDFs and
  recorded provider responses; real documents remain excluded until the
  controller and Antonio decide the transfer and retention conditions.

- On the S3-03 feature branch, an order reading starts only when a seller asks,
  sends the PDF bytes without the file name alongside only the searched active
  catalog items (code, description and unit), records no document text in the
  run or the logs, restricts line reads to SELLER and MANAGER users who see the
  order, hides `printed_text` as `null` at `delete_after` (90 days) or when the
  source triage document is gone, and exposes `purgeExpiredPrintedText` so the
  daily triage purge routine (S3-15) clears `printed_text` in storage (ADR-0026).

- On the S3-04 feature branch, contract extraction starts only when a MANAGER
  asks for a proposal from a classified contract PDF, sends the PDF bytes
  without the file name with zero tools allowed, records no document text in
  the run or the logs, restricts proposal reads and decisions to MANAGER, hides
  pending and discarded `evidence` on read at `delete_after` (90 days) or when
  the source triage document is gone, clears `evidence` to `NULL` atomically on
  late confirmation, and exposes `purgeExpiredEvidence` so the daily triage
  purge routine (S3-15) clears expired `evidence` in storage (ADR-0027).

## 7. Open decisions

None of these is decided in this document.

| #   | Decision                                                                                                                                                                                                                                      | Who decides                       |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| 1   | Which art. 33 case covers each provider. The published DPAs use the EU clauses only; options include asking each provider for the ANPD standard clauses, another art. 33 case, or moving data to Brazil.                                      | DistriLux, with a lawyer          |
| 2   | Who contracts with the providers. Today the accounts belong to the development team, not to DistriLux, so DistriLux has no contract with any of them.                                                                                         | DistriLux and Antonio             |
| 3   | Sign Railway's DPA (DocuSign form) before real data reaches the API.                                                                                                                                                                          | Holder of the Railway account     |
| 4   | The portal runs on Vercel Hobby, which the Vercel DPA does not cover. Accept it (static files only, IP addresses under Vercel's own privacy notice) or move to a covered plan.                                                                | Antonio                           |
| 5   | Publish the Portuguese transparency notice that art. 17, § 2 of Resolution 19/2024 requires, in the portal or in DistriLux's privacy policy.                                                                                                  | DistriLux; text by the team       |
| 6   | Keep the record of processing operations (LGPD art. 37). This inventory can be its starting point.                                                                                                                                            | DistriLux                         |
| 7   | Purge expired sessions and stale sign-in attempts, and decide whether the IP digest needs a secret (HMAC) so it cannot be reversed.                                                                                                           | Antonio (task for a later sprint) |
| 8   | Retention of the loaded order history (S2-10). The spreadsheets are to be deleted now that the load is done; the supply contract retention was decided on 2026-12-06 (section 2).                                                             | DistriLux                         |
| 9   | Whether the 30-day default retention of the Anthropic API is acceptable for the triage PDFs, or a zero data retention agreement is needed.                                                                                                    | DistriLux and Antonio             |
| 10  | Retention of structured order records and non-text imported line fields (`product_code`, `quantity`, `unit`, `printed_unit_price_cents`, `status`). Raw `printed_text` retention was decided on 2026-12-08 (90 days with the PDF, section 2). | DistriLux and Antonio             |

## 8. Sources

Brazilian rules:

- [LGPD, Lei 13.709/2018 (compiled text)](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709compilado.htm)
- [Resolution CD/ANPD 19/2024](https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd/resolucao-cd-anpd-no-19-de-23-de-agosto-de-2024)

Providers:

- Supabase: [DPA](https://supabase.com/legal/dpa), [data residency and transfers FAQ](https://supabase.com/legal/privacy-resources/data-residency-and-transfers-faq), [subprocessors](https://supabase.com/legal/customer-resources/subprocessor-list)
- Railway: [DPA](https://railway.com/legal/dpa), [subprocessors](https://trust.railway.com/item/subprocessors)
- Vercel: [DPA](https://vercel.com/legal/dpa), [privacy notice](https://vercel.com/legal/privacy)
- Anthropic: [Commercial Terms](https://www.anthropic.com/legal/commercial-terms), [DPA](https://www.anthropic.com/legal/data-processing-addendum), [subprocessors](https://www.anthropic.com/subprocessors), [API data retention](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data)

Project:

- [ADR-0005: Hosting on Railway and Supabase](../adr/0005-hosting-on-railway-and-supabase.md)
- [ADR-0009: The portal is hosted on Vercel, not Railway](../adr/0009-portal-hosting-moves-to-vercel.md)
- [ERP listing contract](../erp-api-contract.md)
