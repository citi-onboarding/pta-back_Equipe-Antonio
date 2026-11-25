import { z } from "zod";

import { ErpRequestError, failureKindForStatus } from "./erp-request-error.js";

const customerSchema = z.object({
  codigo: z.string(),
  razaoSocial: z.string(),
  cnpj: z.string(),
  cidade: z.string(),
  uf: z.string(),
  segmento: z.string(),
  limiteCreditoCentavos: z.int(),
  vendedor: z.string(),
  dataCadastro: z.string(),
  status: z.enum(["ATIVO", "BLOQUEADO", "INATIVO"]),
  atualizadoEm: z.string(),
});

const customerPageSchema = z.object({
  dados: z.array(customerSchema),
  pagina: z.int(),
  tamanho: z.int(),
  total: z.int(),
  totalPaginas: z.int(),
});

const productSchema = z.object({
  codigo: z.string(),
  descricao: z.string(),
  categoria: z.string(),
  unidade: z.string(),
  precoTabelaCentavos: z.int(),
  ativo: z.boolean(),
  atualizadoEm: z.string(),
});

const productPageSchema = z.object({
  dados: z.array(productSchema),
  pagina: z.int(),
  tamanho: z.int(),
  total: z.int(),
  totalPaginas: z.int(),
});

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

export function createErpClient(options: {
  baseUrl: string;
  apiKey: string;
  fetch: typeof fetch;
  wait?: (ms: number) => Promise<void>;
}) {
  const wait =
    options.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));

  return {
    async listCustomers(query: {
      page: number;
      pageSize: number;
      updatedSince?: string;
    }) {
      const url = new URL("/v1/clientes", options.baseUrl);
      url.searchParams.set("pagina", String(query.page));
      url.searchParams.set("tamanho", String(query.pageSize));
      if (query.updatedSince !== undefined) {
        url.searchParams.set("atualizadoDesde", query.updatedSince);
      }

      const requestPage = () =>
        options.fetch(url, {
          headers: { "X-Api-Key": options.apiKey },
          redirect: "error",
        });
      let response = await requestPage();
      const delayMs = retryDelayMs(response);
      if (delayMs !== undefined) {
        await response.body?.cancel();
        await wait(delayMs);
        response = await requestPage();
      }
      if (!response.ok) {
        const message = `ERP customer listing failed with HTTP ${String(response.status)}.`;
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
          "ERP customer listing returned an invalid payload.",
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
        throw invalidPayload();
      }
      const page = customerPageSchema.safeParse(body);
      if (!page.success) throw invalidPayload();
      return page.data;
    },

    async listProducts(query: {
      page: number;
      pageSize: number;
      updatedSince?: string;
    }) {
      const url = new URL("/v1/produtos", options.baseUrl);
      url.searchParams.set("pagina", String(query.page));
      url.searchParams.set("tamanho", String(query.pageSize));
      if (query.updatedSince !== undefined) {
        url.searchParams.set("atualizadoDesde", query.updatedSince);
      }

      const requestPage = () =>
        options.fetch(url, {
          headers: { "X-Api-Key": options.apiKey },
          redirect: "error",
        });
      let response = await requestPage();
      const delayMs = retryDelayMs(response);
      if (delayMs !== undefined) {
        await response.body?.cancel();
        await wait(delayMs);
        response = await requestPage();
      }
      if (!response.ok) {
        const message = `ERP product listing failed with HTTP ${String(response.status)}.`;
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
          "ERP product listing returned an invalid payload.",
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
        throw invalidPayload();
      }
      const page = productPageSchema.safeParse(body);
      if (!page.success) throw invalidPayload();
      return page.data;
    },
  };
}
