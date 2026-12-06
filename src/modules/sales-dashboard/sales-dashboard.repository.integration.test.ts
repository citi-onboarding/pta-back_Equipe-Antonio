import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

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

/** A spreadsheet receivable as S2-10 stores it, with synthetic values only. */
async function addHistoryReceivable(
  number: number,
  customerCode: string,
  amountCents: number,
  issuedOn: string,
) {
  await connected().historyReceivable.create({
    data: {
      number,
      customerCode,
      orderNumber: `H-${String(number)}`,
      installment: "1/1",
      amountCents,
      issuedOn: date(issuedOn),
      dueOn: date(issuedOn),
      paidOn: null,
      status: "EM_ABERTO",
      sourceFile: "titulos.csv",
      sourceLine: number + 1,
      payloadDigest: "0".repeat(64),
    },
  });
}

/** An ERP receivable with a chosen title number. */
async function addErpReceivable(
  erpNumber: number,
  customerCode: string,
  amountCents: number,
  issuedOn: string,
) {
  await connected().receivable.create({
    data: {
      erpNumber,
      customerCode,
      erpOrderNumber: erpNumber,
      installment: "1/1",
      amountCents,
      issuedOn: date(issuedOn),
      dueOn: date("2026-12-31"),
      paidOn: null,
      status: "EM_ABERTO",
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

  it("follows the customer's current seller code without a recorded transfer", async () => {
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

describe("ERP revenue by seller at issue", () => {
  beforeEach(async () => {
    await connected()
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, orders, receivables, history_receivables, customer_seller_changes, customers`;
  });

  afterEach(async () => {
    await connected().customerSellerChange.deleteMany();
  });

  function addTransfer(
    customerCode: string,
    previousSellerCode: string,
    newSellerCode: string,
    erpChangedAt: string,
    detectedAt = "2026-11-21T12:00:00Z",
  ) {
    return connected().customerSellerChange.create({
      data: {
        customerCode,
        previousSellerCode,
        newSellerCode,
        erpChangedAt: new Date(erpChangedAt),
        detectedAt: new Date(detectedAt),
      },
    });
  }

  const november = {
    week: { start: "2026-11-16", end: "2026-11-22" },
    previousWeek: { start: "2026-11-09", end: "2026-11-15" },
  };

  it("uses the Recife transfer day in a non-UTC database session", async () => {
    await addCustomer("BEFORE-MIDNIGHT", "Patricia", "PE");
    await addCustomer("AT-MIDNIGHT", "Patricia", "PE");
    await addTransfer(
      "BEFORE-MIDNIGHT",
      "Juliana",
      "Patricia",
      "2026-11-20T02:59:59Z",
    );
    await addTransfer(
      "AT-MIDNIGHT",
      "Juliana",
      "Patricia",
      "2026-11-20T03:00:00Z",
    );
    await addReceivable("BEFORE-MIDNIGHT", 1_000, "2026-11-19");
    await addReceivable("AT-MIDNIGHT", 2_000, "2026-11-19");
    await addReceivable("AT-MIDNIGHT", 4_000, "2026-11-20");

    if (postgres === undefined) throw new Error("Database was not started.");
    const url = new URL(postgres.url);
    url.searchParams.set("options", "-c timezone=Asia/Tokyo");
    const zonedDatabase = createDatabase(url.toString());
    try {
      const zone = await zonedDatabase.$queryRaw<
        { zone: string }[]
      >`SELECT current_setting('TimeZone') AS zone`;
      expect(zone).toEqual([{ zone: "Asia/Tokyo" }]);
      const rows =
        await createSalesDashboardRepository(zonedDatabase).readWeeklyRevenue(
          november,
        );

      expect(bySellerAndState(rows)).toEqual([
        {
          seller: "Juliana",
          state: "PE",
          totalCents: 2_000,
          previousTotalCents: 0,
        },
        {
          seller: "Patricia",
          state: "PE",
          totalCents: 5_000,
          previousTotalCents: 0,
        },
      ]);
    } finally {
      await zonedDatabase.$disconnect();
    }
  });

  it("orders equal ERP transfer timestamps by detection time and row ID", async () => {
    await addCustomer("TIED", "D", "PE");
    const erpChangedAt = "2026-11-20T12:00:00Z";
    const lateDetection = "2026-11-21T13:00:00Z";
    await addTransfer("TIED", "B", "C", erpChangedAt, lateDetection);
    await addTransfer("TIED", "A", "B", erpChangedAt);
    await addTransfer("TIED", "C", "D", erpChangedAt, lateDetection);
    await addReceivable("TIED", 1_000, "2026-11-19");
    await addReceivable("TIED", 2_000, "2026-11-20");

    const rows =
      await createSalesDashboardRepository(connected()).readWeeklyRevenue(
        november,
      );

    expect(bySellerAndState(rows)).toEqual([
      { seller: "A", state: "PE", totalCents: 1_000, previousTotalCents: 0 },
      { seller: "D", state: "PE", totalCents: 2_000, previousTotalCents: 0 },
    ]);
  });

  it("keeps spreadsheet revenue with the current seller across the ERP cutoff", async () => {
    await addCustomer("MIXED", "Patricia", "PE");
    await addTransfer("MIXED", "Juliana", "Patricia", "2026-10-05T12:00:00Z");
    await addHistoryReceivable(501, "MIXED", 1_000, "2026-09-30");
    await addReceivable("MIXED", 2_000, "2026-10-01");

    const rows = await createSalesDashboardRepository(
      connected(),
    ).readWeeklyRevenue({
      week: { start: "2026-09-28", end: "2026-10-04" },
      previousWeek: { start: "2026-09-21", end: "2026-09-27" },
    });

    expect(bySellerAndState(rows)).toEqual([
      {
        seller: "Juliana",
        state: "PE",
        totalCents: 2_000,
        previousTotalCents: 0,
      },
      {
        seller: "Patricia",
        state: "PE",
        totalCents: 1_000,
        previousTotalCents: 0,
      },
    ]);
  });
});

describe("weekly revenue across the spreadsheet history (RN-17)", () => {
  beforeEach(async () => {
    await connected()
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, orders, receivables, history_receivables, customers`;
    await addCustomer("C0001", "Juliana Freitas", "PE");
    await addCustomer("C0002", "Juliana Freitas", "PB");
    await addCustomer("C0003", "Carla Menezes", "PE");
  });

  function read(weekStart: string, weekEnd: string, previous: string[]) {
    return createSalesDashboardRepository(connected()).readWeeklyRevenue({
      week: { start: weekStart, end: weekEnd },
      previousWeek: { start: previous[0] ?? "", end: previous[1] ?? "" },
    });
  }

  it("sums a week before 2026-10-01 and its previous week from the spreadsheet, without orphans", async () => {
    await addHistoryReceivable(101, "C0001", 10_000_000, "2026-09-21");
    await addHistoryReceivable(102, "C0003", 5_230_000, "2026-09-27");
    await addHistoryReceivable(103, "C0001", 4_000_000, "2026-09-14");
    await addHistoryReceivable(104, "C0001", 9_999, "2026-09-13");
    await addHistoryReceivable(105, "C9999", 50_000, "2026-09-22");

    const rows = await read("2026-09-21", "2026-09-27", [
      "2026-09-14",
      "2026-09-20",
    ]);

    expect(bySellerAndState(rows)).toEqual([
      {
        seller: "Carla Menezes",
        state: "PE",
        totalCents: 5_230_000,
        previousTotalCents: 0,
      },
      {
        seller: "Juliana Freitas",
        state: "PE",
        totalCents: 10_000_000,
        previousTotalCents: 4_000_000,
      },
    ]);
  });

  it("joins the spreadsheet before 2026-10-01 and the ERP from that day in the same week", async () => {
    await addHistoryReceivable(201, "C0001", 1_000, "2026-09-28");
    await addHistoryReceivable(202, "C0002", 2_000, "2026-09-30");
    await addErpReceivable(301, "C0001", 3_000, "2026-10-01");
    await addErpReceivable(302, "C0003", 4_000, "2026-10-04");

    const rows = await read("2026-09-28", "2026-10-04", [
      "2026-09-21",
      "2026-09-27",
    ]);

    expect(bySellerAndState(rows)).toEqual([
      {
        seller: "Carla Menezes",
        state: "PE",
        totalCents: 4_000,
        previousTotalCents: 0,
      },
      {
        seller: "Juliana Freitas",
        state: "PB",
        totalCents: 2_000,
        previousTotalCents: 0,
      },
      {
        seller: "Juliana Freitas",
        state: "PE",
        totalCents: 4_000,
        previousTotalCents: 0,
      },
    ]);
  });

  it("counts a title held by both sources once, with the ERP amount", async () => {
    await addHistoryReceivable(5001, "C0001", 70_000, "2026-09-30");
    await addErpReceivable(5001, "C0001", 72_000, "2026-10-01");

    const rows = await read("2026-09-28", "2026-10-04", [
      "2026-09-21",
      "2026-09-27",
    ]);

    expect(rows).toEqual([
      {
        seller: "Juliana Freitas",
        state: "PE",
        totalCents: 72_000,
        previousTotalCents: 0,
      },
    ]);
  });

  it("leaves out the spreadsheet copy of an ERP title even in an earlier week", async () => {
    await addHistoryReceivable(5002, "C0003", 80_000, "2026-09-22");
    await addErpReceivable(5002, "C0003", 81_000, "2026-10-01");

    const spreadsheetWeek = await read("2026-09-21", "2026-09-27", [
      "2026-09-14",
      "2026-09-20",
    ]);
    const erpWeek = await read("2026-09-28", "2026-10-04", [
      "2026-09-21",
      "2026-09-27",
    ]);

    expect(spreadsheetWeek).toEqual([]);
    expect(erpWeek).toEqual([
      {
        seller: "Carla Menezes",
        state: "PE",
        totalCents: 81_000,
        previousTotalCents: 0,
      },
    ]);
  });

  it("keeps a spreadsheet title whose number the ERP reuses for another customer", async () => {
    await addHistoryReceivable(5005, "C0001", 60_000, "2026-09-30");
    await addErpReceivable(5005, "C0003", 65_000, "2026-10-01");

    const rows = await read("2026-09-28", "2026-10-04", [
      "2026-09-21",
      "2026-09-27",
    ]);

    expect(bySellerAndState(rows)).toEqual([
      {
        seller: "Carla Menezes",
        state: "PE",
        totalCents: 65_000,
        previousTotalCents: 0,
      },
      {
        seller: "Juliana Freitas",
        state: "PE",
        totalCents: 60_000,
        previousTotalCents: 0,
      },
    ]);
  });

  it("never counts an ERP row issued before 2026-10-01, and keeps its spreadsheet copy once", async () => {
    await addErpReceivable(5003, "C0001", 90_000, "2026-09-30");
    await addHistoryReceivable(5003, "C0001", 91_000, "2026-09-30");
    await addErpReceivable(5004, "C0001", 50_000, "2026-09-29");

    const rows = await read("2026-09-28", "2026-10-04", [
      "2026-09-21",
      "2026-09-27",
    ]);

    expect(rows).toEqual([
      {
        seller: "Juliana Freitas",
        state: "PE",
        totalCents: 91_000,
        previousTotalCents: 0,
      },
    ]);
  });

  it("attributes a spreadsheet receivable to the customer's current seller and state", async () => {
    await addHistoryReceivable(401, "C0003", 6_000, "2026-09-22");
    await connected().customer.update({
      where: { erpCode: "C0003" },
      data: { sellerCode: "Marcos Viana", state: "PB" },
    });

    const rows = await read("2026-09-21", "2026-09-27", [
      "2026-09-14",
      "2026-09-20",
    ]);

    expect(rows).toEqual([
      {
        seller: "Marcos Viana",
        state: "PB",
        totalCents: 6_000,
        previousTotalCents: 0,
      },
    ]);
  });

  it("reports zero for the previous week of the first loaded receivable", async () => {
    await addHistoryReceivable(501, "C0001", 5_000, "2025-01-06");

    const rows = await read("2025-01-06", "2025-01-12", [
      "2024-12-30",
      "2025-01-05",
    ]);

    expect(rows).toEqual([
      {
        seller: "Juliana Freitas",
        state: "PE",
        totalCents: 5_000,
        previousTotalCents: 0,
      },
    ]);
  });
});

describe("earliest spreadsheet issue date", () => {
  beforeEach(async () => {
    await connected()
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, orders, receivables, history_receivables, customers`;
  });

  it("is null when no spreadsheet receivable is loaded, whatever the ERP holds", async () => {
    await addErpReceivable(601, "C0001", 1_000, "2026-10-02");

    await expect(
      createSalesDashboardRepository(
        connected(),
      ).readEarliestHistoryIssueDate(),
    ).resolves.toBeNull();
  });

  it("is the earliest issue date of the loaded spreadsheet receivables", async () => {
    await addHistoryReceivable(701, "C0001", 1_000, "2026-09-22");
    await addHistoryReceivable(702, "C0002", 1_000, "2025-01-06");
    await addErpReceivable(703, "C0001", 1_000, "2026-10-02");

    await expect(
      createSalesDashboardRepository(
        connected(),
      ).readEarliestHistoryIssueDate(),
    ).resolves.toBe("2025-01-06");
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
