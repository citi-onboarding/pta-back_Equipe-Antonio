import { assert, expect, it } from "vitest";

import { createErpClient } from "./erp-client.js";

it("reads an incremental customer page using the team key", async () => {
  const updatedSince = "2026-11-05T09:00:00-03:00";
  const page = {
    dados: [
      {
        codigo: "C0002",
        razaoSocial: "Example Customer",
        cnpj: "00000000000191",
        cidade: "Recife",
        uf: "PE",
        segmento: "Comercial",
        limiteCreditoCentavos: 12345,
        vendedor: "V01",
        dataCadastro: "2026-10-01",
        status: "ATIVO",
        atualizadoEm: "2026-11-05T10:00:00-03:00",
      },
    ],
    pagina: 2,
    tamanho: 1,
    total: 3,
    totalPaginas: 3,
  };
  const requests: Request[] = [];
  const transport: typeof fetch = (input, init) => {
    requests.push(new Request(input, init));
    return Promise.resolve(Response.json(page));
  };
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "test-team-key",
    fetch: transport,
  });

  const result = await client.listCustomers({
    page: 2,
    pageSize: 1,
    updatedSince,
  });

  expect(requests).toHaveLength(1);
  const [request] = requests;
  assert.isDefined(request);
  const url = new URL(request.url);
  expect(request.method).toBe("GET");
  expect(url.origin).toBe("https://erp.example.test");
  expect(url.pathname).toBe("/v1/clientes");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    pagina: "2",
    tamanho: "1",
    atualizadoDesde: updatedSince,
  });
  expect(request.headers.get("X-Api-Key")).toBe("test-team-key");
  expect(result).toEqual(page);
});
