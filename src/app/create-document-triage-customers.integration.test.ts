import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { createDocumentTriageCustomers } from "./create-document-triage-customers.js";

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

function connected(): Database {
  if (!database) throw new Error("Test database did not start.");
  return database;
}

beforeEach(async () => {
  await connected().$executeRaw`TRUNCATE customers, users CASCADE`;
});

let sequence = 0;

async function insertUser(
  role: "SELLER" | "MANAGER",
  sellerCode: string | null,
) {
  sequence += 1;
  return connected().user.create({
    data: {
      email: `triage-customers-${String(sequence)}@example.test`,
      passwordHash: "synthetic-hash",
      role,
      sellerCode,
    },
  });
}

async function insertCustomer(overrides: {
  erpCode: string;
  companyName?: string;
  cnpj: string;
  sellerCode?: string;
}) {
  return connected().customer.create({
    data: {
      companyName: "Synthetic Company",
      city: "Recife",
      state: "PE",
      segment: "Construtoras",
      creditLimitCents: 5_000_000,
      sellerCode: "SELL-1",
      registeredOn: new Date("2026-10-01T00:00:00Z"),
      status: "ATIVO",
      erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      ...overrides,
    },
  });
}

describe("the customer lookup of the document triage, against PostgreSQL", () => {
  it("finds a customer whose stored CNPJ has punctuation by its 14 digits", async () => {
    // The CNPJ is stored as the ERP sent it, with no reformatting, and a
    // lookup ignores the punctuation on either side.
    const seller = await insertUser("SELLER", "SELL-1");
    await insertCustomer({
      erpCode: "C0001",
      companyName: "Punctuated Company",
      cnpj: "11.222.333/0001-81",
    });
    const customers = createDocumentTriageCustomers(connected());

    const found = await customers.findByCnpj("11222333000181", {
      id: seller.id,
      role: "SELLER",
    });

    expect(found).toEqual([
      {
        code: "C0001",
        companyName: "Punctuated Company",
        cnpj: "11.222.333/0001-81",
      },
    ]);
  });

  it("still finds a customer whose stored CNPJ is only digits", async () => {
    const seller = await insertUser("SELLER", "SELL-1");
    await insertCustomer({ erpCode: "C0002", cnpj: "11222333000181" });
    const customers = createDocumentTriageCustomers(connected());

    const found = await customers.findByCnpj("11222333000181", {
      id: seller.id,
      role: "SELLER",
    });

    expect(found.map((customer) => customer.code)).toEqual(["C0002"]);
  });

  it("does not match a different CNPJ that only shares some digits", async () => {
    const seller = await insertUser("SELLER", "SELL-1");
    await insertCustomer({ erpCode: "C0003", cnpj: "11.222.333/0001-81" });
    const customers = createDocumentTriageCustomers(connected());

    const found = await customers.findByCnpj("11222333000100", {
      id: seller.id,
      role: "SELLER",
    });

    expect(found).toEqual([]);
  });

  it("keeps a seller inside the own portfolio and lets a manager see every one", async () => {
    const seller = await insertUser("SELLER", "SELL-1");
    const manager = await insertUser("MANAGER", null);
    await insertCustomer({
      erpCode: "C0004",
      cnpj: "11.222.333/0001-81",
      sellerCode: "SELL-1",
    });
    await insertCustomer({
      erpCode: "C0005",
      cnpj: "11.222.333/0002-62",
      sellerCode: "SELL-2",
    });
    await insertCustomer({
      erpCode: "C0006",
      cnpj: "11222333000262",
      sellerCode: "SELL-2",
    });
    const customers = createDocumentTriageCustomers(connected());

    const ofSeller = await customers.findByCnpj("11222333000262", {
      id: seller.id,
      role: "SELLER",
    });
    const ofManager = await customers.findByCnpj("11222333000262", {
      id: manager.id,
      role: "MANAGER",
    });

    expect(ofSeller).toEqual([]);
    expect(ofManager.map((customer) => customer.code)).toEqual([
      "C0005",
      "C0006",
    ]);
  });

  it("finds nothing for a seller without a seller code", async () => {
    const withoutCode = await insertUser("SELLER", null);
    await insertCustomer({ erpCode: "C0007", cnpj: "11.222.333/0001-81" });
    const customers = createDocumentTriageCustomers(connected());

    const found = await customers.findByCnpj("11222333000181", {
      id: withoutCode.id,
      role: "SELLER",
    });

    expect(found).toEqual([]);
  });

  it("answers at most five customers, in code order, when the same CNPJ is on several", async () => {
    const seller = await insertUser("SELLER", "SELL-1");
    for (const code of ["C0016", "C0012", "C0011", "C0015", "C0013", "C0014"]) {
      await insertCustomer({
        erpCode: code,
        cnpj: code === "C0014" ? "11222333000181" : "11.222.333/0001-81",
      });
    }
    const customers = createDocumentTriageCustomers(connected());

    const found = await customers.findByCnpj("11222333000181", {
      id: seller.id,
      role: "SELLER",
    });

    expect(found.map((customer) => customer.code)).toEqual([
      "C0011",
      "C0012",
      "C0013",
      "C0014",
      "C0015",
    ]);
  });

  it("keeps the name search working and inside the portfolio", async () => {
    const seller = await insertUser("SELLER", "SELL-1");
    await insertCustomer({
      erpCode: "C0021",
      companyName: "Construtora Maracatu",
      cnpj: "11.222.333/0001-81",
    });
    await insertCustomer({
      erpCode: "C0022",
      companyName: "Construtora Outro Vendedor",
      cnpj: "11.222.333/0002-62",
      sellerCode: "SELL-2",
    });
    const customers = createDocumentTriageCustomers(connected());

    const found = await customers.searchByName("construtora", {
      id: seller.id,
      role: "SELLER",
    });

    expect(found.map((customer) => customer.code)).toEqual(["C0021"]);
  });

  it("finds a customer by name ignoring case and accents, only inside the portfolio", async () => {
    const seller = await insertUser("SELLER", "SELL-1");
    const otherSeller = await insertUser("SELLER", "SELL-2");
    await insertCustomer({
      erpCode: "C0031",
      companyName: "AÇAÍ COMÉRCIO LTDA",
      cnpj: "11.222.333/0001-81",
    });
    const customers = createDocumentTriageCustomers(connected());

    const found = await customers.searchByName("acai comercio", {
      id: seller.id,
      role: "SELLER",
    });
    const ofOtherSeller = await customers.searchByName("acai comercio", {
      id: otherSeller.id,
      role: "SELLER",
    });

    expect(found.map((customer) => customer.code)).toEqual(["C0031"]);
    expect(ofOtherSeller).toEqual([]);
  });

  it("applies the limit of five after the accent-blind name match, in code order", async () => {
    const seller = await insertUser("SELLER", "SELL-1");
    await insertCustomer({
      erpCode: "C0040",
      companyName: "Padaria Sem Relação",
      cnpj: "11.222.333/0001-81",
    });
    for (const code of ["C0046", "C0042", "C0041", "C0045", "C0043", "C0044"]) {
      await insertCustomer({
        erpCode: code,
        companyName: `Elétrica ${code}`,
        cnpj: "11.222.333/0001-81",
      });
    }
    const customers = createDocumentTriageCustomers(connected());

    const found = await customers.searchByName("eletrica", {
      id: seller.id,
      role: "SELLER",
    });

    expect(found.map((customer) => customer.code)).toEqual([
      "C0041",
      "C0042",
      "C0043",
      "C0044",
      "C0045",
    ]);
  });
});
