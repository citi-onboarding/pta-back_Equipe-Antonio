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
import type {
  CategoryShareRow,
  MonthRevenueRow,
  RevenueRow,
} from "./sales-dashboard.service.js";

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

type RawQuery = (...args: unknown[]) => Promise<unknown>;
type Transaction = (work: unknown, options?: unknown) => Promise<unknown>;

/**
 * A database whose first raw query, made directly or inside a transaction it
 * opens, runs `afterFirstRead` before returning its rows. The hook commits
 * through another connection, so it lands between two reads of the
 * repository.
 */
function interleaved(
  client: Database,
  afterFirstRead: () => Promise<void>,
): Database {
  let pending: (() => Promise<void>) | undefined = afterFirstRead;
  const wrap = <Client extends object>(target: Client): Client =>
    new Proxy(target, {
      get(object, property) {
        const value: unknown = Reflect.get(object, property);
        if (property === "$queryRaw") {
          const query = value as RawQuery;
          return async (...args: unknown[]) => {
            const rows = await query.apply(object, args);
            const hook = pending;
            pending = undefined;
            if (hook !== undefined) await hook();
            return rows;
          };
        }
        if (property === "$transaction") {
          const transaction = value as Transaction;
          return (work: unknown, options?: unknown) =>
            transaction.call(
              object,
              typeof work === "function"
                ? (inner: object) =>
                    (work as (inner: object) => unknown)(wrap(inner))
                : work,
              options,
            );
        }
        return value;
      },
    });
  return wrap(client);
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
  orderNumber = `H-${String(number)}`,
) {
  await connected().historyReceivable.create({
    data: {
      number,
      customerCode,
      orderNumber,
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

/** A seller transfer as the ERP synchronization records it (S1-05). */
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

function bySellerAndState(rows: RevenueRow[]): RevenueRow[] {
  return [...rows].sort((a, b) =>
    `${a.seller}|${a.state}`.localeCompare(`${b.seller}|${b.state}`),
  );
}

function bySeller<Row extends { seller: string }>(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => a.seller.localeCompare(b.seller));
}

function byNumberAndCategory(
  shares: CategoryShareRow[] | null,
): CategoryShareRow[] {
  return [...(shares ?? [])].sort(
    (a, b) =>
      a.number - b.number ||
      String(a.category).localeCompare(String(b.category)),
  );
}

describe("weekly revenue repository", () => {
  beforeEach(async () => {
    await connected()
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, order_imports, order_import_lines, order_import_reviews, orders, receivables, customers`;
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
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, order_imports, order_import_lines, order_import_reviews, orders, receivables, history_receivables, customer_seller_changes, customers`;
  });

  afterEach(async () => {
    await connected().customerSellerChange.deleteMany();
  });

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

  it("attributes spreadsheet and ERP revenue to the seller at issue across the ERP cutoff", async () => {
    await addCustomer("MIXED", "Patricia", "PE");
    await addCustomer("STAYS", "Carla", "PB");
    await addTransfer("MIXED", "Juliana", "Patricia", "2026-10-05T12:00:00Z");
    await addHistoryReceivable(501, "MIXED", 1_000, "2026-09-30");
    await addHistoryReceivable(502, "STAYS", 4_000, "2026-09-29");
    await addReceivable("MIXED", 2_000, "2026-10-01");

    const rows = await createSalesDashboardRepository(
      connected(),
    ).readWeeklyRevenue({
      week: { start: "2026-09-28", end: "2026-10-04" },
      previousWeek: { start: "2026-09-21", end: "2026-09-27" },
    });

    // Both MIXED titles predate its first transfer, so they count for the
    // seller before it; STAYS has no transfer and keeps its current seller.
    expect(bySellerAndState(rows)).toEqual([
      {
        seller: "Carla",
        state: "PB",
        totalCents: 4_000,
        previousTotalCents: 0,
      },
      {
        seller: "Juliana",
        state: "PE",
        totalCents: 3_000,
        previousTotalCents: 0,
      },
    ]);
  });

  it("gives each title the same seller in the week and in the month", async () => {
    await addCustomer("SURUBIM", "Patricia", "PE");
    await addTransfer("SURUBIM", "Juliana", "Patricia", "2026-11-20T12:00:00Z");
    await addReceivable("SURUBIM", 800_000, "2026-11-17");
    await addReceivable("SURUBIM", 300_000, "2026-11-21");
    const repository = createSalesDashboardRepository(connected());

    const week = await repository.readWeeklyRevenue(november);
    const month = await repository.readMonthDetail(
      { start: "2026-11-01", end: "2026-11-30" },
      { categories: false },
    );

    expect(
      bySeller(week).map(({ seller, totalCents }) => ({ seller, totalCents })),
    ).toEqual([
      { seller: "Juliana", totalCents: 800_000 },
      { seller: "Patricia", totalCents: 300_000 },
    ]);
    expect(bySeller(month.sellers)).toEqual([
      { seller: "Juliana", totalCents: 800_000 },
      { seller: "Patricia", totalCents: 300_000 },
    ]);
  });
});

describe("weekly revenue across the spreadsheet history (RN-17)", () => {
  beforeEach(async () => {
    await connected()
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, order_imports, order_import_lines, order_import_reviews, orders, receivables, history_receivables, customers`;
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
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, order_imports, order_import_lines, order_import_reviews, orders, receivables, history_receivables, customers`;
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

describe("monthly revenue repository (RN-17)", () => {
  beforeEach(async () => {
    await connected()
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, order_imports, order_import_lines, order_import_reviews, orders, receivables, history_receivables, customer_seller_changes, customers`;
    await addCustomer("C0001", "Juliana Freitas", "PE");
    await addCustomer("C0002", "Carla Menezes", "PB");
  });

  function byMonth(rows: MonthRevenueRow[]): MonthRevenueRow[] {
    return [...rows].sort((a, b) => a.month.localeCompare(b.month));
  }

  it("sums each month of both sources inside the period, at the month edges, without orphans", async () => {
    await addHistoryReceivable(1_001, "C0001", 10_000, "2026-03-01");
    await addHistoryReceivable(1_002, "C0002", 20_000, "2026-03-31");
    await addHistoryReceivable(1_003, "C0001", 4_000, "2026-02-28");
    await addHistoryReceivable(1_004, "C9999", 99_000, "2026-03-15");
    await addHistoryReceivable(1_005, "C0001", 7_000, "2024-12-31");
    await addHistoryReceivable(1_007, "C0001", 8_000, "2026-04-01");
    await addErpReceivable(9_002, "C9999", 55_000, "2026-10-05");
    await addErpReceivable(9_003, "C0002", 1_000, "2026-10-31");
    await addErpReceivable(9_004, "C0001", 6_000, "2027-01-01");

    const rows = await createSalesDashboardRepository(
      connected(),
    ).readMonthlyRevenue({ start: "2025-01-01", end: "2026-12-31" });

    expect(byMonth(rows)).toEqual([
      { month: "2026-02", totalCents: 4_000 },
      { month: "2026-03", totalCents: 30_000 },
      { month: "2026-04", totalCents: 8_000 },
      { month: "2026-10", totalCents: 1_000 },
    ]);
  });

  it("counts title 51234 once, in the ERP month with the ERP amount", async () => {
    await addHistoryReceivable(51_234, "C0001", 70_000, "2026-09-30");
    await addHistoryReceivable(1_006, "C0001", 3_000, "2026-09-10");
    await addErpReceivable(51_234, "C0001", 72_000, "2026-10-02");

    const rows = await createSalesDashboardRepository(
      connected(),
    ).readMonthlyRevenue({ start: "2025-01-01", end: "2026-12-31" });

    expect(byMonth(rows)).toEqual([
      { month: "2026-09", totalCents: 3_000 },
      { month: "2026-10", totalCents: 72_000 },
    ]);
  });

  it("keeps a spreadsheet title whose number the ERP reuses for another customer, in its own month", async () => {
    await addHistoryReceivable(5005, "C0001", 60_000, "2026-09-30");
    await addErpReceivable(5005, "C0002", 65_000, "2026-10-01");

    const rows = await createSalesDashboardRepository(
      connected(),
    ).readMonthlyRevenue({ start: "2025-01-01", end: "2026-12-31" });

    expect(byMonth(rows)).toEqual([
      { month: "2026-09", totalCents: 60_000 },
      { month: "2026-10", totalCents: 65_000 },
    ]);
  });

  it("keeps both titles when the ERP reuses a spreadsheet number for another customer", async () => {
    await addHistoryReceivable(51_234, "C0001", 70_000, "2026-09-30");
    await addErpReceivable(51_234, "C0002", 72_000, "2026-10-02");

    const rows = await createSalesDashboardRepository(
      connected(),
    ).readMonthlyRevenue({ start: "2025-01-01", end: "2026-12-31" });

    expect(byMonth(rows)).toEqual([
      { month: "2026-09", totalCents: 70_000 },
      { month: "2026-10", totalCents: 72_000 },
    ]);
  });
});

async function addProduct(erpCode: string, category: string) {
  await connected().product.create({
    data: {
      erpCode,
      description: `Synthetic ${erpCode}`,
      category,
      unit: "UN",
      listPriceCents: 100,
      active: true,
      erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
    },
  });
}

let nextItemLine = 1;

/** A spreadsheet order as S2-10 stores it, with synthetic items [product, quantity, unit price]. */
async function addHistoryOrder(
  orderNumber: string,
  sellerCode: string,
  items: [productCode: string, quantity: number, unitPriceCents: number][],
  cancelled = false,
) {
  await connected().historyOrder.create({
    data: {
      orderNumber,
      orderedOn: date("2026-03-02"),
      customerCode: "C0001",
      sellerCode,
      cancelled,
      payloadDigest: "0".repeat(64),
    },
  });
  for (const [productCode, quantity, unitPriceCents] of items) {
    const sourceLine = nextItemLine++;
    await connected().historyOrderItem.create({
      data: {
        sourceFile: "Pedidos 2025-2026 - Comercial.xlsx",
        sourceLine,
        orderNumber,
        productCode,
        quantity,
        unit: "UN",
        unitPriceCents,
        totalCents: quantity * unitPriceCents,
        identityDigest: sourceLine.toString(16).padStart(64, "0"),
        payloadDigest: "0".repeat(64),
      },
    });
  }
}

describe("month detail repository", () => {
  const march = { start: "2026-03-01", end: "2026-03-31" };

  beforeEach(async () => {
    await connected()
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, order_imports, order_import_lines, order_import_reviews, orders, products, receivables, history_order_items, history_orders, history_receivables, customer_seller_changes, customers`;
    await addCustomer("C0001", "Juliana Freitas", "PE");
    await addCustomer("C0002", "Carla Menezes", "PB");
    await addProduct("P00001", "Cabos");
    await addProduct("P00002", "Disjuntores");
    await addHistoryOrder("40480", "Patricia Lins", [
      ["P00001", 2, 3_000],
      ["P00002", 4, 1_000],
    ]);
    await addHistoryOrder("40481", "Juliana Freitas", []);
    await addHistoryOrder("40482", "Juliana Freitas", [
      ["P00001", 1, 2_000],
      ["P09999", 1, 1_000],
    ]);
    await addHistoryOrder("40483", "Carla Menezes", [["P00002", 5, 100]], true);
    await addHistoryReceivable(2_001, "C0001", 10_001, "2026-03-05", "40480");
    await addHistoryReceivable(2_002, "C0001", 700, "2026-03-06", "40481");
    await addHistoryReceivable(2_003, "C0002", 3_000, "2026-03-31", "40482");
    await addHistoryReceivable(2_004, "C0002", 500, "2026-03-01", "40483");
    await addHistoryReceivable(2_005, "C9999", 9_000, "2026-03-10", "40480");
    await addHistoryReceivable(2_006, "C0001", 8_000, "2026-02-28", "40480");
    await addHistoryReceivable(2_007, "C0001", 400, "2026-03-20", "49999");
  });

  it("sums the month by the customer's current seller, cancelled orders included, without orphans", async () => {
    const { sellers: rows } = await createSalesDashboardRepository(
      connected(),
    ).readMonthDetail(march, { categories: true });

    expect([...rows].sort((a, b) => a.seller.localeCompare(b.seller))).toEqual([
      { seller: "Carla Menezes", totalCents: 3_500 },
      { seller: "Juliana Freitas", totalCents: 11_101 },
    ]);
  });

  it("splits a month with a transfer in the middle by the seller at issue, with the same total", async () => {
    const november = { start: "2026-11-01", end: "2026-11-30" };
    await addCustomer("SURUBIM", "Patricia", "PE");
    await addReceivable("SURUBIM", 800_000, "2026-11-17");
    await addReceivable("SURUBIM", 300_000, "2026-11-21");
    const repository = createSalesDashboardRepository(connected());
    const before = await repository.readMonthDetail(november, {
      categories: false,
    });
    const beforeSeries = await repository.readMonthlyRevenue(november);

    await addTransfer("SURUBIM", "Juliana", "Patricia", "2026-11-20T12:00:00Z");
    const after = await repository.readMonthDetail(november, {
      categories: false,
    });
    const afterSeries = await repository.readMonthlyRevenue(november);

    expect(before.sellers).toEqual([
      { seller: "Patricia", totalCents: 1_100_000 },
    ]);
    expect(bySeller(after.sellers)).toEqual([
      { seller: "Juliana", totalCents: 800_000 },
      { seller: "Patricia", totalCents: 300_000 },
    ]);
    expect(afterSeries).toEqual([{ month: "2026-11", totalCents: 1_100_000 }]);
    expect(afterSeries).toEqual(beforeSeries);
  });

  it("attributes a spreadsheet month to the seller before the first transfer, keeping the series and the categories", async () => {
    const repository = createSalesDashboardRepository(connected());
    const before = await repository.readMonthDetail(march, {
      categories: true,
    });
    const beforeSeries = await repository.readMonthlyRevenue(march);

    // C0001 moves to its current seller only in April, so its March
    // spreadsheet titles count for the seller before that first transfer.
    await addTransfer(
      "C0001",
      "Patricia Lins",
      "Juliana Freitas",
      "2026-04-01T12:00:00Z",
    );
    const after = await repository.readMonthDetail(march, {
      categories: true,
    });
    const afterSeries = await repository.readMonthlyRevenue(march);

    expect(bySeller(before.sellers)).toEqual([
      { seller: "Carla Menezes", totalCents: 3_500 },
      { seller: "Juliana Freitas", totalCents: 11_101 },
    ]);
    expect(bySeller(after.sellers)).toEqual([
      { seller: "Carla Menezes", totalCents: 3_500 },
      { seller: "Patricia Lins", totalCents: 11_101 },
    ]);
    expect(afterSeries).toEqual(beforeSeries);
    expect(byNumberAndCategory(after.shares)).toEqual(
      byNumberAndCategory(before.shares),
    );
  });

  it("reads each receivable of the month with the item total of each category of its order", async () => {
    const { shares } = await createSalesDashboardRepository(
      connected(),
    ).readMonthDetail(march, { categories: true });

    expect(
      [...(shares ?? [])].sort(
        (a, b) =>
          a.number - b.number ||
          String(a.category).localeCompare(String(b.category)),
      ),
    ).toEqual([
      {
        number: 2_001,
        amountCents: 10_001,
        category: "Cabos",
        itemCents: 6_000,
      },
      {
        number: 2_001,
        amountCents: 10_001,
        category: "Disjuntores",
        itemCents: 4_000,
      },
      { number: 2_002, amountCents: 700, category: null, itemCents: 0 },
      {
        number: 2_003,
        amountCents: 3_000,
        category: "Cabos",
        itemCents: 2_000,
      },
      { number: 2_003, amountCents: 3_000, category: null, itemCents: 1_000 },
      {
        number: 2_004,
        amountCents: 500,
        category: "Disjuntores",
        itemCents: 500,
      },
      { number: 2_007, amountCents: 400, category: null, itemCents: 0 },
    ]);
  });

  it("reads only the seller rows when categories are not asked for", async () => {
    const { sellers, shares } = await createSalesDashboardRepository(
      connected(),
    ).readMonthDetail(march, { categories: false });

    expect(sellers.reduce((sum, row) => sum + row.totalCents, 0)).toBe(14_601);
    expect(shares).toBeNull();
  });

  it("reads the sellers and the categories from one snapshot when a receivable commits between them", async () => {
    const repository = createSalesDashboardRepository(
      interleaved(connected(), async () => {
        await addHistoryReceivable(
          2_008,
          "C0001",
          5_000,
          "2026-03-15",
          "40480",
        );
      }),
    );

    const { sellers, shares } = await repository.readMonthDetail(march, {
      categories: true,
    });

    const receivables = new Map(
      (shares ?? []).map((share) => [share.number, share.amountCents]),
    );
    expect(receivables.has(2_008)).toBe(false);
    expect(sellers.reduce((sum, row) => sum + row.totalCents, 0)).toBe(14_601);
    expect([...receivables.values()].reduce((a, b) => a + b, 0)).toBe(14_601);
    // The receivable did commit: the next read sees it.
    const after = await createSalesDashboardRepository(
      connected(),
    ).readMonthDetail(march, { categories: false });
    expect(after.sellers.reduce((sum, row) => sum + row.totalCents, 0)).toBe(
      19_601,
    );
  });
});

describe("history load pending count", () => {
  const generation = "1".repeat(64);
  /** The three sources the history load records, in its order. */
  const SOURCE_FILES = [
    "Clientes - Comercial.xlsx",
    "Pedidos 2025-2026 - Comercial.xlsx",
    "titulos.csv",
  ];

  beforeEach(async () => {
    await connected()
      .$executeRaw`TRUNCATE history_load_counts, history_load_issues, sync_runs RESTART IDENTITY`;
  });

  async function addRun(
    result: "running" | "completed" | "interrupted" | "failed",
    pendingByFile: number[],
  ): Promise<number> {
    const run = await connected().syncRun.create({
      data: {
        kind: "history_load",
        startedAt: new Date("2026-12-01T10:00:00Z"),
        endedAt: result === "running" ? null : new Date("2026-12-01T10:05:00Z"),
        result,
      },
      select: { id: true },
    });
    await connected().historyLoadCount.createMany({
      data: pendingByFile.map((pending, index) => ({
        runId: run.id,
        generationDigest: generation,
        sourceFile: SOURCE_FILES[index] ?? `extra-${String(index)}.csv`,
        read: 10 + pending,
        loaded: 10,
        discarded: 0,
        pending,
        corrected: 0,
      })),
    });
    return run.id;
  }

  function pending() {
    return createSalesDashboardRepository(connected()).readHistoryPending();
  }

  it("counts the pending titles of the latest completed load, not the other files", async () => {
    await addRun("completed", [9, 9, 9]);
    await addRun("completed", [3, 5, 4]);

    await expect(pending()).resolves.toBe(4);
  });

  it("is zero for a completed load whose titles file has no pending line", async () => {
    await addRun("completed", [3, 5, 0]);

    await expect(pending()).resolves.toBe(0);
  });

  it("ignores a later load that is still running, failed or was interrupted", async () => {
    await addRun("completed", [3, 5, 4]);
    await addRun("running", [0, 0, 100]);
    await addRun("failed", [0, 0, 200]);
    await addRun("interrupted", [0, 0, 300]);

    await expect(pending()).resolves.toBe(4);
  });

  it("is zero for a completed load without count rows", async () => {
    await addRun("completed", [3, 5, 4]);
    await addRun("completed", []);

    await expect(pending()).resolves.toBe(0);
  });

  it("is null when no history load has completed", async () => {
    await addRun("failed", [7]);
    await connected().syncRun.create({
      data: {
        kind: "erp_sync",
        startedAt: new Date("2026-12-01T11:00:00Z"),
        endedAt: new Date("2026-12-01T11:01:00Z"),
        result: "completed",
      },
    });

    await expect(pending()).resolves.toBeNull();
  });
});

describe("overdue receivables repository", () => {
  beforeEach(async () => {
    await connected()
      .$executeRaw`TRUNCATE contracts, order_status_changes, order_items, order_imports, order_import_lines, order_import_reviews, orders, receivables, customers`;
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
