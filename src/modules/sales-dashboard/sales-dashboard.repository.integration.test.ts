import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import { createSalesDashboardRepository } from "./sales-dashboard.repository.js";
import type { RevenueRow } from "./sales-dashboard.service.js";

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
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

function date(value: string): Date {
  return new Date(`${value}T00:00:00Z`);
}

async function addCustomer(erpCode: string, sellerCode: string, state: string) {
  await connected().customer.create({
    data: {
      erpCode,
      companyName: `Synthetic ${erpCode}`,
      cnpj: "00000000000191",
      city: "Recife",
      state,
      segment: "Construtora",
      creditLimitCents: 5_000_000,
      sellerCode,
      registeredOn: date("2025-01-01"),
      status: "ATIVO",
      erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
    },
  });
}

let nextNumber = 1;

async function addReceivable(
  customerCode: string,
  amountCents: number,
  issuedOn: string,
  paidOn: string | null = null,
  dueOn = "2026-12-31",
  status?: "PAGO" | "EM_ABERTO" | "VENCIDO",
) {
  const erpNumber = nextNumber++;
  await connected().receivable.create({
    data: {
      erpNumber,
      customerCode,
      erpOrderNumber: erpNumber,
      installment: "1/1",
      amountCents,
      issuedOn: date(issuedOn),
      dueOn: date(dueOn),
      paidOn: paidOn === null ? null : date(paidOn),
      status: status ?? (paidOn === null ? "EM_ABERTO" : "PAGO"),
      erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
    },
  });
}

function bySellerAndState(rows: RevenueRow[]): RevenueRow[] {
  return [...rows].sort((a, b) =>
    `${a.seller}|${a.state}`.localeCompare(`${b.seller}|${b.state}`),
  );
}

describe("weekly revenue repository", () => {
  beforeEach(async () => {
    await connected()
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, orders, receivables, customers`;
    await addCustomer("C0001", "Juliana Freitas", "PE");
    await addCustomer("C0002", "Juliana Freitas", "PB");
    await addCustomer("C0003", "Carla Menezes", "PE");
    await addReceivable("C0001", 10_000, "2026-11-23", "2026-11-24");
    await addReceivable("C0001", 5_000, "2026-11-29");
    await addReceivable("C0001", 7_000, "2026-11-22");
    await addReceivable("C0001", 9_999, "2026-11-30");
    await addReceivable("C0002", 3_000, "2026-11-25");
    await addReceivable("C0003", 2_000, "2026-11-16");
    await addReceivable("C0003", 4_000, "2026-11-15");
    await addReceivable("C9999", 50_000, "2026-11-24");
  });

  it("sums each receivable once per week by current seller and state, without orphans", async () => {
    const rows = await createSalesDashboardRepository(
      connected(),
    ).readWeeklyRevenue({
      week: { start: "2026-11-23", end: "2026-11-29" },
      previousWeek: { start: "2026-11-16", end: "2026-11-22" },
    });

    expect(bySellerAndState(rows)).toEqual([
      {
        seller: "Carla Menezes",
        state: "PE",
        totalCents: 0,
        previousTotalCents: 2_000,
      },
      {
        seller: "Juliana Freitas",
        state: "PB",
        totalCents: 3_000,
        previousTotalCents: 0,
      },
      {
        seller: "Juliana Freitas",
        state: "PE",
        totalCents: 15_000,
        previousTotalCents: 7_000,
      },
    ]);
  });

  it("reads the sums of a chosen earlier week", async () => {
    const rows = await createSalesDashboardRepository(
      connected(),
    ).readWeeklyRevenue({
      week: { start: "2026-11-16", end: "2026-11-22" },
      previousWeek: { start: "2026-11-09", end: "2026-11-15" },
    });

    expect(bySellerAndState(rows)).toEqual([
      {
        seller: "Carla Menezes",
        state: "PE",
        totalCents: 2_000,
        previousTotalCents: 4_000,
      },
      {
        seller: "Juliana Freitas",
        state: "PE",
        totalCents: 7_000,
        previousTotalCents: 0,
      },
    ]);
  });

  it("follows the customer's current seller code", async () => {
    await connected().customer.update({
      where: { erpCode: "C0003" },
      data: { sellerCode: "Marcos Viana" },
    });

    const rows = await createSalesDashboardRepository(
      connected(),
    ).readWeeklyRevenue({
      week: { start: "2026-11-23", end: "2026-11-29" },
      previousWeek: { start: "2026-11-16", end: "2026-11-22" },
    });

    expect(rows).toContainEqual({
      seller: "Marcos Viana",
      state: "PE",
      totalCents: 0,
      previousTotalCents: 2_000,
    });
    expect(rows.map((row) => row.seller)).not.toContain("Carla Menezes");
  });
});

describe("overdue receivables repository", () => {
  beforeEach(async () => {
    await connected()
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, orders, receivables, customers`;
    nextNumber = 1;
    await addCustomer("C0001", "Juliana Freitas", "PE");
    await addCustomer("C0002", "Carla Menezes", "PB");
    // 1: unpaid, due long ago, ERP status still EM_ABERTO.
    await addReceivable(
      "C0001",
      1_234_500,
      "2026-10-01",
      null,
      "2026-10-24",
      "EM_ABERTO",
    );
    // 2 and 3: unpaid, due today and later.
    await addReceivable("C0001", 1_000, "2026-11-01", null, "2026-11-30");
    await addReceivable("C0001", 1_000, "2026-11-01", null, "2026-12-05");
    // 4: paid after its due date, ERP status still VENCIDO.
    await addReceivable(
      "C0002",
      2_000,
      "2026-10-01",
      "2026-11-10",
      "2026-10-15",
      "VENCIDO",
    );
    // 5: unpaid and past due, but its customer is not copied.
    await addReceivable("C9999", 9_000, "2026-10-01", null, "2026-10-15");
    // 6: unpaid, due yesterday.
    await addReceivable(
      "C0002",
      3_000,
      "2026-11-01",
      null,
      "2026-11-29",
      "VENCIDO",
    );
  });

  it("selects unpaid receivables due before the date, with their customer", async () => {
    const rows = await createSalesDashboardRepository(
      connected(),
    ).readOverdueReceivables({ asOf: "2026-11-30" });

    expect([...rows].sort((a, b) => a.number - b.number)).toEqual([
      {
        customerCode: "C0001",
        companyName: "Synthetic C0001",
        seller: "Juliana Freitas",
        state: "PE",
        number: 1,
        amountCents: 1_234_500,
        dueOn: "2026-10-24",
      },
      {
        customerCode: "C0002",
        companyName: "Synthetic C0002",
        seller: "Carla Menezes",
        state: "PB",
        number: 6,
        amountCents: 3_000,
        dueOn: "2026-11-29",
      },
    ]);
  });

  it("does not list a receivable due on the date itself", async () => {
    const rows = await createSalesDashboardRepository(
      connected(),
    ).readOverdueReceivables({ asOf: "2026-11-29" });

    expect(rows.map((row) => row.number)).toEqual([1]);
  });
});
