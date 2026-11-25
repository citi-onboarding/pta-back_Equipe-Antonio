import { afterAll, beforeAll, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import { createErpSyncRepository } from "./erp-sync.repository.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function connectedDatabase(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

const customer = {
  codigo: "C0002",
  razaoSocial: "Synthetic Builder",
  cnpj: "00000000000191",
  cidade: "Recife",
  uf: "PE",
  segmento: "Construtora",
  limiteCreditoCentavos: 5_000_000,
  vendedor: "V01",
  dataCadastro: "2026-10-01",
  status: "ATIVO",
  atualizadoEm: "2026-11-24T10:00:00-03:00",
} as const;

it("keeps one customer per ERP code and replaces its credit limit on replay", async () => {
  const repository = createErpSyncRepository(connectedDatabase());
  const updated = {
    ...customer,
    limiteCreditoCentavos: 9_000_000,
    atualizadoEm: "2026-11-24T10:40:00-03:00",
  };

  await repository.saveCustomers([customer]);
  await repository.saveCustomers([customer]);
  await repository.saveCustomers([updated]);
  await repository.saveCustomers([updated]);

  const stored = await repository.findCustomers();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    erpCode: "C0002",
    creditLimitCents: 9_000_000,
  });
  expect(Number.isInteger(stored[0]?.creditLimitCents)).toBe(true);
});
