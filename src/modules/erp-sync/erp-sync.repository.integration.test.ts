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

it("stores every customer field from one page and reads them in code order", async () => {
  const database = connectedDatabase();
  const repository = createErpSyncRepository(database);
  const blocked = {
    codigo: "C0010",
    razaoSocial: "Synthetic Retailer",
    cnpj: "11222333000181",
    cidade: "Natal",
    uf: "RN",
    segmento: "Revenda",
    limiteCreditoCentavos: 1_100_000,
    vendedor: "V03",
    dataCadastro: "2025-01-31",
    status: "BLOQUEADO",
    atualizadoEm: "2026-11-24T10:00:00-03:00",
  } as const;
  const inactive = {
    codigo: "C0003",
    razaoSocial: "Synthetic Installer",
    cnpj: "44555666000199",
    cidade: "Maceio",
    uf: "AL",
    segmento: "Instaladora",
    limiteCreditoCentavos: 60_000_000,
    vendedor: "V05",
    dataCadastro: "2026-12-01",
    status: "INATIVO",
    atualizadoEm: "2026-11-24T23:30:00-03:00",
  } as const;

  await repository.saveCustomers([blocked, inactive]);

  const rows = await database.customer.findMany({
    where: { erpCode: { in: ["C0003", "C0010"] } },
    orderBy: { erpCode: "asc" },
  });
  expect(rows).toEqual([
    {
      erpCode: "C0003",
      companyName: "Synthetic Installer",
      cnpj: "44555666000199",
      city: "Maceio",
      state: "AL",
      segment: "Instaladora",
      creditLimitCents: 60_000_000,
      sellerCode: "V05",
      registeredOn: new Date("2026-12-01T00:00:00.000Z"),
      status: "INATIVO",
      erpUpdatedAt: new Date("2026-11-25T02:30:00.000Z"),
    },
    {
      erpCode: "C0010",
      companyName: "Synthetic Retailer",
      cnpj: "11222333000181",
      city: "Natal",
      state: "RN",
      segment: "Revenda",
      creditLimitCents: 1_100_000,
      sellerCode: "V03",
      registeredOn: new Date("2025-01-31T00:00:00.000Z"),
      status: "BLOQUEADO",
      erpUpdatedAt: new Date("2026-11-24T13:00:00.000Z"),
    },
  ]);

  const codes = (await repository.findCustomers()).map(
    (customer) => customer.erpCode,
  );
  expect(codes.filter((code) => code === "C0003" || code === "C0010")).toEqual([
    "C0003",
    "C0010",
  ]);
  expect(codes).toEqual([...codes].sort());
});
