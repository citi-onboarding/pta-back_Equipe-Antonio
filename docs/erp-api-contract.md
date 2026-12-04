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

The Swagger does not state a numeric per-key request quota or whether `atualizadoDesde` includes records with exactly the supplied timestamp. These must not be guessed. Date fields have no declared `format` either. The client validates them against the shapes of the Swagger examples: `YYYY-MM-DD` for `dataCadastro`, `emissao`, `vencimento` and `pagamento`, and ISO date-times with an offset for `atualizadoEm`. The S1-05 task also leaves open whether receivables issued before 2026-10-01 count toward available credit; that business decision belongs to Sérgio.

The three listing operations in the published OpenAPI document do not declare an ordering parameter, cursor, snapshot token or stable-order guarantee. This is an absence of a documented guarantee, not proof of how the ERP currently orders records. The sync detects a changed `total` or repeated identifier during a scan and replays that resource; a concurrent reorder with the same total can still omit a record without being observable from these responses. Confirm the ERP's behavior with its owner before treating a completed round as proof of complete coverage during concurrent changes.

## Reads at submission (S2-04)

The Swagger also publishes `GET /v1/clientes/{codigo}`, `GET /v1/produtos/{codigo}` and `/v1/pedidos`. The order submission reads `GET /v1/clientes/{codigo}` (a `404` means the customer no longer exists) and `GET /v1/titulos?cliente=…&emissaoDesde=2026-10-01` with `tamanho=50`, up to 3 pages: at most 4 reads per submission, each with the ADR-0003 retry, within 15 seconds (ADR-0019). The synchronization keeps its own page size.
