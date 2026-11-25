import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import { createErpClient } from "../../shared/erp/erp-client.js";
import { createErpSyncRepository } from "./erp-sync.repository.js";
import { createErpSyncService } from "./erp-sync.service.js";

let postgres: TestPostgres;
let database: Database;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

beforeEach(async () => {
  await database.$transaction([
    database.customer.deleteMany(),
    database.product.deleteMany(),
    database.receivable.deleteMany(),
    database.syncState.deleteMany(),
  ]);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

const customer = {
  codigo: "C0098",
  razaoSocial: "Synthetic Round Customer",
  cnpj: "00000000000191",
  cidade: "Recife",
  uf: "PE",
  segmento: "Revenda",
  limiteCreditoCentavos: 123_456,
  vendedor: "V01",
  dataCadastro: "2026-10-01",
  status: "ATIVO",
  atualizadoEm: "2026-11-25T12:00:00Z",
};
const product = {
  codigo: "P00098",
  descricao: "Synthetic Round Product",
  categoria: "Cabos",
  unidade: "UN",
  precoTabelaCentavos: 2_345,
  ativo: true,
  atualizadoEm: "2026-11-25T12:00:00Z",
};
const receivable = {
  numero: 900298,
  cliente: customer.codigo,
  pedidoErp: 42098,
  parcela: "1/1",
  valorCentavos: 6_789,
  emissao: "2026-11-25",
  vencimento: "2026-12-25",
  pagamento: null,
  status: "EM_ABERTO",
  atualizadoEm: "2026-11-25T12:00:00Z",
};

function page(data: unknown[], number = 1, pages = 1) {
  return Response.json({
    dados: data,
    pagina: number,
    tamanho: 1,
    total: pages,
    totalPaginas: pages,
  });
}

function service(transport: typeof fetch, now: () => number) {
  return Promise.resolve(
    createErpSyncService({
      client: createErpClient({
        baseUrl: "https://erp.example.test",
        apiKey: "synthetic-key",
        fetch: transport,
      }),
      repository: createErpSyncRepository(database),
      now,
      maxDurationMs: 290_000,
      overlapMs: 1_000,
      pageSize: 1,
    }),
  );
}

it("copies every page of all resources in the initial round", async () => {
  const requests: string[] = [];
  const transport: typeof fetch = (input) => {
    const url = new URL(new Request(input).url);
    const number = Number(url.searchParams.get("pagina"));
    requests.push(url.pathname + ":" + String(number));
    expect(url.searchParams.has("atualizadoDesde")).toBe(false);
    const data =
      url.pathname === "/v1/clientes"
        ? { ...customer, codigo: "C009" + String(number) }
        : url.pathname === "/v1/produtos"
          ? { ...product, codigo: "P0009" + String(number) }
          : { ...receivable, numero: 900290 + number };
    return Promise.resolve(page([data], number, 2));
  };
  const round = await service(transport, Date.now);
  expect(await round.run()).toMatchObject({ status: "completed" });
  expect(requests).toEqual([
    "/v1/clientes:1",
    "/v1/clientes:2",
    "/v1/produtos:1",
    "/v1/produtos:2",
    "/v1/titulos:1",
    "/v1/titulos:2",
  ]);
  expect(await database.customer.count()).toBe(2);
  expect(await database.product.count()).toBe(2);
  expect(await database.receivable.count()).toBe(2);
});

it("uses the prior round boundary with overlap and replays an incremental update", async () => {
  const started = Date.now();
  let now = started;
  let roundNumber = 0;
  const filters: (string | null)[] = [];
  const transport: typeof fetch = (input) => {
    const url = new URL(new Request(input).url);
    filters.push(url.searchParams.get("atualizadoDesde"));
    const data =
      url.pathname === "/v1/clientes"
        ? {
            ...customer,
            limiteCreditoCentavos: roundNumber ? 987_654 : 123_456,
          }
        : url.pathname === "/v1/produtos"
          ? product
          : receivable;
    return Promise.resolve(page([data]));
  };
  const round = await service(transport, () => now);
  await round.run();
  roundNumber = 1;
  now += 60_000;
  await round.run();
  expect(filters.slice(0, 3)).toEqual([null, null, null]);
  expect(filters.slice(3)).toEqual(
    Array(3).fill(new Date(started - 1_000).toISOString()),
  );
  now += 60_000;
  await round.run();
  expect(await database.customer.count()).toBe(1);
  expect(
    await database.customer.findUnique({ where: { erpCode: customer.codigo } }),
  ).toMatchObject({ creditLimitCents: 987_654 });
});

it("resumes an interrupted page using a new service instance", async () => {
  const requests: number[] = [];
  let fail = true;
  const transport: typeof fetch = (input) => {
    const url = new URL(new Request(input).url);
    if (url.pathname !== "/v1/clientes") return Promise.resolve(page([]));
    const number = Number(url.searchParams.get("pagina"));
    requests.push(number);
    if (number === 2 && fail)
      return Promise.resolve(new Response(null, { status: 502 }));
    return Promise.resolve(
      page([{ ...customer, codigo: "C009" + String(number) }], number, 2),
    );
  };
  expect(await (await service(transport, Date.now)).run()).toMatchObject({
    status: "interrupted",
  });
  expect(await database.customer.count()).toBe(1);
  expect(
    await createErpSyncRepository(database).findCheckpoint("customers"),
  ).toMatchObject({ nextPage: 2 });
  fail = false;
  expect(await (await service(transport, Date.now)).run()).toMatchObject({
    status: "completed",
  });
  expect(requests).toEqual([1, 2, 2]);
  expect(await database.customer.count()).toBe(2);
});

it("stops before requesting a page when the round budget is exhausted", async () => {
  const start = Date.now();
  let requests = 0;
  const transport: typeof fetch = () => {
    requests += 1;
    return Promise.resolve(page([customer], 1, 2));
  };
  let clockReads = 0;
  const timedRound = await service(transport, () => {
    clockReads += 1;
    return clockReads === 1 ? start : start + 290_000;
  });
  expect(await timedRound.run()).toMatchObject({ status: "interrupted" });
  expect(await database.customer.count()).toBe(0);
  expect(requests).toBe(0);
});
