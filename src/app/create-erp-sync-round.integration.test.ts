import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import type { Environment } from "../shared/config/env.js";
import { createErpSyncRound } from "./create-erp-sync-round.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

const environment = {
  ERP_API_URL: "https://erp.example.test",
  ERP_API_KEY: "synthetic-key",
} as Environment;

const orders: { numero: number; referenciaPortal: null; criadoEm: string }[] =
  [];

function stubErp() {
  vi.stubGlobal("fetch", (input: Request | string | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const requested = Number(url.searchParams.get("pagina"));
    if (url.pathname !== "/v1/pedidos")
      return Promise.resolve(
        Response.json({
          dados: [],
          pagina: requested,
          tamanho: 20,
          total: 0,
          totalPaginas: 0,
        }),
      );
    return Promise.resolve(
      Response.json({
        dados: orders.slice((requested - 1) * 50, requested * 50),
        pagina: requested,
        tamanho: 50,
        total: orders.length,
        totalPaginas: Math.ceil(orders.length / 50),
      }),
    );
  });
}

it("counts the ERP orders in the round the production composition runs (S3-19)", async () => {
  if (database === undefined) throw new Error("Database was not started.");
  stubErp();
  let nowMs = Date.parse("2026-12-09T12:00:00Z");
  const round = createErpSyncRound(database, environment, {
    now: () => nowMs,
  });

  expect(await round()).toEqual({ status: "completed" });
  expect(
    await database.erpOrderCountState.findUniqueOrThrow({ where: { id: 1 } }),
  ).toMatchObject({ lastNumero: 0, lastPage: 1 });

  nowMs += 3_600_000;
  orders.push(
    { numero: 1, referenciaPortal: null, criadoEm: "2026-12-09T12:30:00Z" },
    { numero: 2, referenciaPortal: null, criadoEm: "2026-12-09T12:40:00Z" },
  );
  expect(await round()).toEqual({ status: "completed" });

  const [december] = await database.erpOrderMonthCount.findMany();
  expect(december).toMatchObject({ orders: 2, withPortalReference: 0 });
});
