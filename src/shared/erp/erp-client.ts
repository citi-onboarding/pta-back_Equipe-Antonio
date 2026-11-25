import { z } from "zod";

import { ErpRequestError, failureKindForStatus } from "./erp-request-error.js";

function pageOf<ItemSchema extends z.ZodType>(itemSchema: ItemSchema) {
  return z.object({
    dados: z.array(itemSchema),
    pagina: z.int(),
    tamanho: z.int(),
    total: z.int(),
    totalPaginas: z.int(),
  });
}

/** Calendar dates as in the Swagger examples, such as `2021-12-20`. */
const erpDate = z.iso.date();
/** Modification times with an offset, such as `2026-11-05T09:00:00-03:00`. */
const erpDateTime = z.iso.datetime({ offset: true });

const customerSchema = z.object({
  codigo: z.string(),
  razaoSocial: z.string(),
  cnpj: z.string(),
  cidade: z.string(),
  uf: z.string(),
  segmento: z.string(),
  limiteCreditoCentavos: z.int(),
  vendedor: z.string(),
  dataCadastro: erpDate,
  status: z.enum(["ATIVO", "BLOQUEADO", "INATIVO"]),
  atualizadoEm: erpDateTime,
});

const customerPageSchema = pageOf(customerSchema);

export type ErpCustomer = z.output<typeof customerSchema>;

const productSchema = z.object({
  codigo: z.string(),
  descricao: z.string(),
  categoria: z.string(),
  unidade: z.string(),
  precoTabelaCentavos: z.int(),
  ativo: z.boolean(),
  atualizadoEm: erpDateTime,
});

const productPageSchema = pageOf(productSchema);

export type ErpProduct = z.output<typeof productSchema>;

const receivableSchema = z.object({
  numero: z.int(),
  cliente: z.string(),
  pedidoErp: z.int(),
  parcela: z.string(),
  valorCentavos: z.int(),
  emissao: erpDate,
  vencimento: erpDate,
  pagamento: erpDate.nullable(),
  status: z.enum(["PAGO", "EM_ABERTO", "VENCIDO"]),
  atualizadoEm: erpDateTime,
});

const receivablePageSchema = pageOf(receivableSchema);

export type ErpReceivable = z.output<typeof receivableSchema>;

const unadvertisedOutageDelayMs = 1000;
const maxClientRetryDelayMs = 5 * 60 * 1000;

function advertisedDelayMs(response: Response): number | undefined {
  const retryAfter = response.headers.get("Retry-After");
  if (retryAfter === null || !/^\d+$/.test(retryAfter)) return undefined;

  return Number(retryAfter) * 1000;
}

function retryDelayMs(response: Response): number | undefined {
  if (response.status !== 429 && response.status !== 503) return undefined;

  if (response.headers.get("Retry-After") === null && response.status === 503) {
    return unadvertisedOutageDelayMs;
  }

  const delayMs = advertisedDelayMs(response);
  return delayMs !== undefined && delayMs < maxClientRetryDelayMs
    ? delayMs
    : undefined;
}

interface ListQuery {
  page: number;
  pageSize: number;
  updatedSince?: string;
  /** Absolute round deadline in milliseconds since the Unix epoch. */
  deadlineMs?: number;
}

export function createErpClient(options: {
  baseUrl: string;
  apiKey: string;
  fetch: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const wait =
    options.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));

  async function listPage<PageSchema extends z.ZodType>(
    path: string,
    resourceLabel: string,
    pageSchema: PageSchema,
    query: ListQuery,
  ): Promise<z.output<PageSchema>> {
    const url = new URL(path, options.baseUrl);
    url.searchParams.set("pagina", String(query.page));
    url.searchParams.set("tamanho", String(query.pageSize));
    if (query.updatedSince !== undefined) {
      url.searchParams.set("atualizadoDesde", query.updatedSince);
    }

    const controller = new AbortController();
    const timeoutError = () =>
      new ErpRequestError(
        `ERP ${resourceLabel} listing exceeded the round deadline.`,
        { kind: "timeout", status: undefined, retryAfterMs: undefined },
      );
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    if (query.deadlineMs !== undefined) {
      const remainingMs = query.deadlineMs - now();
      if (remainingMs <= 0) throw timeoutError();
      deadlineTimer = setTimeout(() => {
        controller.abort(timeoutError());
      }, remainingMs);
    }
    try {
      const requestPage = () => {
        controller.signal.throwIfAborted();
        return options.fetch(url, {
          headers: { "X-Api-Key": options.apiKey },
          redirect: "error",
          signal: controller.signal,
        });
      };
      let response = await requestPage();
      const delayMs = retryDelayMs(response);
      if (
        delayMs !== undefined &&
        (query.deadlineMs === undefined || delayMs < query.deadlineMs - now())
      ) {
        await response.body?.cancel();
        await wait(delayMs);
        response = await requestPage();
      }
      if (!response.ok) {
        const message = `ERP ${resourceLabel} listing failed with HTTP ${String(response.status)}.`;
        const kind = failureKindForStatus(response.status);
        if (kind !== undefined) {
          throw new ErpRequestError(message, {
            kind,
            status: response.status,
            retryAfterMs: advertisedDelayMs(response),
          });
        }
        throw new Error(message);
      }
      const invalidPayload = () =>
        new ErpRequestError(
          `ERP ${resourceLabel} listing returned an invalid payload.`,
          {
            kind: "invalid_payload",
            status: response.status,
            retryAfterMs: undefined,
          },
        );
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        controller.signal.throwIfAborted();
        throw invalidPayload();
      }
      const page = pageSchema.safeParse(body);
      if (!page.success) throw invalidPayload();
      return page.data;
    } catch (error) {
      if (controller.signal.aborted) throw timeoutError();
      throw error;
    } finally {
      clearTimeout(deadlineTimer);
    }
  }

  return {
    listCustomers: (query: ListQuery) =>
      listPage("/v1/clientes", "customer", customerPageSchema, query),
    listProducts: (query: ListQuery) =>
      listPage("/v1/produtos", "product", productPageSchema, query),
    listReceivables: (query: ListQuery) =>
      listPage("/v1/titulos", "receivable", receivablePageSchema, query),
  };
}
