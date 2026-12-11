# ERP listing contract for S1-05

Source: [DistriLux ERP API 3.3.0 Swagger](https://pta-erp-api.onrender.com/docs/), inspected on 2026-11-24 and rechecked on 2026-11-25. This records the published contract; no authenticated ERP requests were made.

| Resource    | Listing endpoint   | Incremental filter            | Other documented filters                                                                            | ERP identifier |
| ----------- | ------------------ | ----------------------------- | --------------------------------------------------------------------------------------------------- | -------------- |
| Customers   | `GET /v1/clientes` | `atualizadoDesde` (date-time) | `uf`, `status` (`ATIVO`, `BLOQUEADO`, `INATIVO`)                                                    | `codigo`       |
| Products    | `GET /v1/produtos` | `atualizadoDesde` (date-time) | `categoria`, `ativo` (`true`, `false`)                                                              | `codigo`       |
| Receivables | `GET /v1/titulos`  | `atualizadoDesde` (date-time) | `cliente`, `status` (`PAGO`, `EM_ABERTO`, `VENCIDO`), `emissaoDesde` (date), `vencimentoAte` (date) | `numero`       |

All three listings accept `pagina` (default `1`) and `tamanho` (default `20`, from 1 to 50 in the Swagger 3.3.0; a larger value is a `422`). A successful response contains `dados`, `pagina`, `tamanho`, `total`, and `totalPaginas`. The ERP accepts the team key in the `X-Api-Key` header and represents monetary values as integer cents. The receivables listing is described as covering titles issued since **2026-10-01**.

The documented listing failures are `401` for a missing or invalid key, `422` for invalid parameters, `429` for rate limiting, and `503` for unavailability. Both `429` and `503` direct clients to the `Retry-After` header. Error bodies use `application/problem+json`. `502` and `504` come from the proxy of the hosting provider, not from the listing contract; the synchronization treats them as unavailability.

The `status` of a title is the ERP's value as of its `atualizadoEm`. The contract does not say whether moving from `EM_ABERTO` to `VENCIDO` just because the due date passed changes `atualizadoEm`, so an incremental read may keep the old status. Consumers must compute delay from `due_on` and `paid_on`.

The Swagger does not state a numeric per-key request quota or whether `atualizadoDesde` includes records with exactly the supplied timestamp. These must not be guessed. A measurement on 2026-11-30 saw `ratelimit-limit: 20` with a 60-second window per key and no hourly or daily limit in the headers; this is an observation of the team ERP, not a published contract, and can change. Date fields have no declared `format` either. The client validates them against the shapes of the Swagger examples: `YYYY-MM-DD` for `dataCadastro`, `emissao`, `vencimento` and `pagamento`, and ISO date-times with an offset for `atualizadoEm`. The S1-05 task also leaves open whether receivables issued before 2026-10-01 count toward available credit; that business decision belongs to Sérgio.

The three listing operations in the published OpenAPI document do not declare an ordering parameter, cursor, snapshot token or stable-order guarantee. This is an absence of a documented guarantee, not proof of how the ERP currently orders records. The sync detects a changed `total` or repeated identifier during a scan and replays that resource; a concurrent reorder with the same total can still omit a record without being observable from these responses. Confirm the ERP's behavior with its owner before treating a completed round as proof of complete coverage during concurrent changes.

## Reads at submission (S2-04)

The Swagger also publishes `GET /v1/clientes/{codigo}`, `GET /v1/produtos/{codigo}` and `/v1/pedidos`. The order submission reads `GET /v1/clientes/{codigo}` (a `404` means the customer no longer exists) and every complete page of `GET /v1/titulos?cliente=…&emissaoDesde=2026-10-01` with `tamanho=50`, each with the ADR-0003 retry, within one 15-second deadline (ADR-0039). The order detail reads the same customer and pages to show live credit, within its own 5-second deadline and remembered for 60 seconds (ADR-0039). The synchronization keeps its own page size.

## Reads of a manual customer refresh (S3-13)

`POST /api/v1/customers/{code}/refresh` makes the same reads as the submission: `GET /v1/clientes/{codigo}` and every complete page of `GET /v1/titulos?cliente=…&emissaoDesde=2026-10-01` with `tamanho=50`. Each read may be repeated at most once within one 15-second deadline (ADR-0039). A customer is refreshed at most once every 120 seconds, across all instances. No read is made while a rate-limit cooldown is active or while a round holds the lease. A `429` with `Retry-After` received by a refresh records that wait as the synchronization cooldown (`erp_sync_status.cooldown_until`, extended and never shortened, capped at 5 minutes), so no refresh or round calls the ERP until it ends; a round triggered within that wait answers `cooling_down`. Each user can start at most five refreshes per rolling minute across customers, sessions, and instances (S3-42 D2), so one user's typical burst (10 calls) stays under the quota of about 20 calls per minute. The portal returns 429 with `Retry-After` when that limit is reached, before taking the synchronization lease or calling the ERP. Since every page is read, a customer with many titles spends one call per page of 50 titles on each refresh.

## Order creation and reconciliation (S2-05)

`POST /v1/pedidos` takes the `X-Api-Key` and a required `Idempotency-Key` header and a strict body: `cliente`, `itens` (1 to 50, each with `produto` and `quantidade` from 1 to 9999) and the optional `referenciaPortal` (1 to 64 characters). A `201` returns `numero`, `status` (`RECEBIDO`), `cliente`, `itens` with `descricao`, `precoUnitarioCentavos` and `subtotalCentavos`, `valorTotalCentavos`, `referenciaPortal` and `criadoEm`. Documented failures: `400` (missing key), `401`, `409` (key used with other content), `422`, `429` and `503`.

`GET /v1/pedidos` accepts `pagina`, `tamanho` (up to 50) and `status`. It has **no filter by `referenciaPortal`** and documents no ordering, so the portal reads every page to find an order. `GET /v1/pedidos/{numero}` exists and the portal does not use it, because the number is unknown when it reconciles.

The search can also read from the end (review item 35.1, ADR-0021), and that mode relies on two things the Swagger does not publish:

- **`criadoEm`.** The Swagger declares no format for it. The portal uses it only as an ISO date-time with an offset (`Z` or `±hh:mm`, such as `2026-12-04T00:00:00Z`). A row of a page read from the end without the field, without an offset or with only a date sends the search back to every page. The `criadoEm` of a `201` is read the same way, only to log `ORDER_ERP_SEARCH_MISSED` when it is before the search anchor; a `201` without it, or without an offset, is still accepted.
- **Order of the listing.** The probes saw the orders in ascending `numero` and `criadoEm`, one page at a time: an observation, not a guarantee. A search from the end checks on every page it reads, and across the page read before it, that `numero` strictly increases and `criadoEm` never decreases (ties allowed); anything else sends it back to every page. Before `ERP_ORDER_WRITES=on`, confirm the default order of `GET /v1/pedidos` with the ERP owner (a question, not a change to the ERP) and make one full read of several pages as proof.

### Probe of the team ERP, 2026-12-04

Customer `C0010`, product `P00046`, quantity 1, references starting with `probe-s2-05-b6c2d9b6`. The order listing was empty before it. Two orders were created and remain in the ERP: **70028** and **70029**.

| Call                                     | Answer                                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| First post with key K1                   | `503` problem body, **yet order 70028 had been created** and was listed with the reference before any repetition |
| K1 with the same content, twice          | `201` with the identical body of 70028; no second order                                                          |
| K1 with quantity 2                       | `409`, title `Conflito de idempotência`, detail `Esta Idempotency-Key já foi usada com outro conteúdo.`          |
| Key K2 with the unknown product `P99999` | `422`, generic `detail`, `erros: [{"campo": "itens.0.produto", "mensagem": "produto não existe"}]`               |
| K2 with valid content                    | `201`, order 70029: a `422` does not use up the key                                                              |

- The listing came in ascending number order with two orders, which is no guarantee. An empty listing answers `total` 0 and `totalPaginas` 0; two orders fit in one page.
- No receivable with these `pedidoErp` numbers existed for `C0010` right after the orders nor about 90 minutes later.
- Responses took between 130 ms and 1 s. The ERP was already awake, so the cold start was not measured.
- A refused customer and a `429` were not provoked; the portal reads a refused customer from a `422` field `cliente` or from the customer code in the messages.

The portal treats `503`, like `502`, `504`, `500`, a deadline or a transport failure, as an uncertain creation and checks the listing before any new attempt (ADR-0021).

### Probe of the team ERP, 2026-12-05 (two simultaneous posts)

Authorized in the review of S2-05 (D65). Customer `C0010`, product `P00046`, quantity 1, reference `probe-s2-05-concurrent-19c889a3`, one new key sent by two `POST /v1/pedidos` at the same time.

| Call                          | Answer                                                                    |
| ----------------------------- | ------------------------------------------------------------------------- |
| Two posts, same key, together | both `201` in about 250 ms with the same body, order **70031**            |
| Listing 5 seconds later       | `total` 3 (70028, 70029, 70031); **one** order with the probe's reference |

- The ERP keeps one order for two simultaneous requests with the same key, at least while it is awake. The portal still waits 30 seconds before a retry from `SEND_ERROR` (ADR-0021), or longer when a `429` on the `POST` advertised a later `Retry-After`, counted for at most 24 hours (ADR-0040).
- Order **70031** remains in the team ERP, with 70028 and 70029. The number 70030 did not appear in the listing.
- Every listed order carried `numero`, `status`, `cliente`, `itens` (`produto`, `descricao`, `quantidade`, `precoUnitarioCentavos`, `subtotalCentavos`), `valorTotalCentavos`, `referenciaPortal` and `criadoEm`. An order created without a reference was not seen, so the portal reads other orders only for their number and reference.
