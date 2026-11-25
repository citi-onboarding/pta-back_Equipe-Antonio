import { z } from "zod";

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

export function createErpClient(options: {
  baseUrl: string;
  apiKey: string;
  fetch: typeof fetch;
}) {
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
      if (response.status === 503) {
        const retryAfter = response.headers.get("Retry-After");
        if (retryAfter !== null && /^\d+$/.test(retryAfter)) {
          const seconds = Number(retryAfter);
          if (seconds < 5 * 60) {
            await response.body?.cancel();
            await new Promise<void>((resolve) =>
              setTimeout(resolve, seconds * 1000),
            );
            response = await requestPage();
          }
        }
      }
      if (!response.ok) {
        throw new Error(
          `ERP customer listing failed with HTTP ${String(response.status)}.`,
        );
      }
      return customerPageSchema.parse(await response.json());
    },
  };
}
