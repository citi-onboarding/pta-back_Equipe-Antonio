import { createHash, randomBytes } from "node:crypto";
import { Writable } from "node:stream";

import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import type { WeeklyRevenue } from "../modules/sales-dashboard/sales-dashboard.service.js";
import type { Role } from "../shared/database/generated/enums.js";
import * as logging from "../shared/logging/logger.js";
import { createApp } from "./create-app.js";

const MONDAY_00H_RECIFE = Date.parse("2026-11-30T03:00:00Z");
const SUNDAY_22H_RECIFE = Date.parse("2026-11-30T01:00:00Z");

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let app: ReturnType<typeof createApp>;
const tokens: Record<string, string> = {};
const userIds: Record<string, string> = {};

function connected(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

async function signIn(name: string, role: Role, sellerCode: string | null) {
  const user = await connected().user.create({
    data: {
      email: `${name.toLowerCase()}@example.com`,
      passwordHash: "not-used-by-these-tests",
      role,
      sellerCode,
    },
  });
  const token = randomBytes(32).toString("base64url");
  await connected().session.create({
    data: {
      userId: user.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      tokenDigest: createHash("sha256").update(token).digest("hex"),
    },
  });
  tokens[name] = token;
  userIds[name] = user.id;
}

async function addCustomerWithOverdue(
  erpCode: string,
  sellerCode: string,
  state: string,
  erpNumber: number,
) {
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
      registeredOn: new Date("2025-01-01T00:00:00Z"),
      status: "ATIVO",
      erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
    },
  });
  await connected().receivable.create({
    data: {
      erpNumber,
      customerCode: erpCode,
      erpOrderNumber: erpNumber,
      installment: "1/1",
      amountCents: 10_000 * erpNumber,
      issuedOn: new Date("2026-11-24T00:00:00Z"),
      dueOn: new Date("2026-10-24T00:00:00Z"),
      paidOn: null,
      status: "EM_ABERTO",
      erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
    },
  });
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  await signIn("MANAGER", "MANAGER", null);
  await signIn("FINANCE", "FINANCE", null);
  await signIn("ADMIN", "ADMIN", null);
  await signIn("SELLER_A", "SELLER", "Juliana Freitas");
  await signIn("SELLER_B", "SELLER", "Carla Menezes");
  await signIn("SELLER_NONE", "SELLER", null);
  await addCustomerWithOverdue("C0001", "Juliana Freitas", "PE", 1);
  await addCustomerWithOverdue("C0002", "Carla Menezes", "PB", 2);
  app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      LOG_LEVEL: "silent",
    }),
    salesDashboard: { now: () => MONDAY_00H_RECIFE },
  });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function appAt(instant: number) {
  if (postgres === undefined) throw new Error("Database was not started.");
  return createApp({
    database: connected(),
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      LOG_LEVEL: "silent",
    }),
    salesDashboard: { now: () => instant },
  });
}

/**
 * Neutralizes the fields pino adds to every line (clock, process, host,
 * duration and request id), whose digits could contain a figure by chance.
 */
function withoutLogNoise(output: string): string {
  return output.replace(
    /"(time|pid|hostname|responseTime|id)":("[^"]*"|\d+)/g,
    '"$1":0',
  );
}

function get(path: string, user?: string, target = app) {
  const call = request(target).get(path).timeout(5_000);
  return user === undefined
    ? call
    : call.set("Authorization", `Bearer ${tokens[user] ?? ""}`);
}

function customerCodes(body: unknown): string[] {
  return (body as { customers: { customerCode: string }[] }).customers.map(
    (customer) => customer.customerCode,
  );
}

describe("weekly revenue access", () => {
  it("documents the seller at issue for every title in the week and the month", async () => {
    const response = await get("/openapi.json").expect(200);
    const document = response.body as {
      paths: Record<string, { get: { description: string } }>;
    };
    for (const path of [
      "/api/v1/sales-dashboard/weekly-revenue",
      "/api/v1/sales-dashboard/monthly-revenue",
      "/api/v1/sales-dashboard/monthly-revenue/{month}",
    ]) {
      const description = document.paths[path]?.get.description;
      expect(description).toMatch(
        /every title, from the spreadsheet history or the ERP copy, .*seller on its Recife issue date/i,
      );
      expect(description).toMatch(
        /without a recorded transfer keeps (its|the) current seller/i,
      );
      expect(description).not.toMatch(/spreadsheet titles[^.]*current seller/i);
      expect(description).not.toMatch(
        /attributed to the customer's current seller/i,
      );
    }
  });

  it("keeps the empty state and a seller-state pair with offsetting receivables", async () => {
    const seller = "Synthetic seller";
    const fixtures = [
      {
        code: "WEEKLY-EMPTY-UF",
        state: "",
        number: 803,
        amountCents: 12_345,
        reversal: 0,
      },
      {
        code: "WEEKLY-ZERO-UF",
        state: "PE",
        number: 804,
        amountCents: 2_001,
        reversal: -2_001,
      },
    ];
    try {
      for (const { code, state, number, amountCents, reversal } of fixtures) {
        await addCustomerWithOverdue(code, seller, state, number);
        const first = await connected().receivable.update({
          where: { erpNumber: number },
          data: { amountCents, issuedOn: new Date("2026-11-17T00:00:00Z") },
        });
        if (reversal !== 0) {
          await connected().receivable.create({
            data: {
              erpNumber: 805,
              customerCode: code,
              erpOrderNumber: 805,
              installment: first.installment,
              amountCents: reversal,
              issuedOn: new Date("2026-11-21T00:00:00Z"),
              dueOn: first.dueOn,
              status: first.status,
              erpUpdatedAt: first.erpUpdatedAt,
            },
          });
        }
      }

      const { body } = await get(
        "/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-11-16",
        "MANAGER",
      ).expect(200);
      const empty = { state: "", totalCents: 12_345, previousTotalCents: 0 };
      const zero = { state: "PE", totalCents: 0, previousTotalCents: 0 };
      expect(body.totalCents).toBe(12_345);
      expect(body.byState).toEqual([empty, zero]);
      expect(body.bySellerAndState).toEqual([
        { seller, ...empty },
        { seller, ...zero },
      ]);
    } finally {
      const customerCode = { in: fixtures.map(({ code }) => code) };
      await connected().receivable.deleteMany({ where: { customerCode } });
      await connected().customer.deleteMany({
        where: { erpCode: customerCode },
      });
    }
  });

  it("reattributes ERP revenue in the same session without changing totals or states", async () => {
    const customerCode = "SURUBIM";
    const juliana = "Juliana Freitas";
    const patricia = "Patrícia";
    await addCustomerWithOverdue(customerCode, patricia, "PE", 800);
    try {
      await connected().receivable.update({
        where: { erpNumber: 800 },
        data: {
          amountCents: 800_000,
          issuedOn: new Date("2026-11-17T00:00:00Z"),
        },
      });
      await connected().receivable.createMany({
        data: [
          { erpNumber: 801, amountCents: 300_000, day: "2026-11-21" },
          { erpNumber: 802, amountCents: 100_000, day: "2026-11-11" },
        ].map(({ erpNumber, amountCents, day }) => ({
          erpNumber,
          customerCode,
          erpOrderNumber: erpNumber,
          installment: "1/1",
          amountCents,
          issuedOn: new Date(`${day}T00:00:00Z`),
          dueOn: new Date("2026-12-31T00:00:00Z"),
          status: "EM_ABERTO",
          erpUpdatedAt: new Date("2026-11-23T12:00:00Z"),
        })),
      });

      const path =
        "/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-11-16";
      const before = await get(path, "MANAGER").expect(200);
      await connected().customerSellerChange.create({
        data: {
          customerCode,
          previousSellerCode: juliana,
          newSellerCode: patricia,
          erpChangedAt: new Date("2026-11-20T12:00:00Z"),
          detectedAt: new Date("2026-11-21T12:00:00Z"),
        },
      });
      const after = await get(path, "MANAGER").expect(200);

      await connected().$transaction([
        connected().customerSellerChange.create({
          data: {
            customerCode,
            previousSellerCode: patricia,
            newSellerCode: "Carla Menezes",
            erpChangedAt: new Date("2026-11-23T12:00:00Z"),
            detectedAt: new Date("2026-11-24T12:00:00Z"),
          },
        }),
        connected().customer.update({
          where: { erpCode: customerCode },
          data: { sellerCode: "Carla Menezes" },
        }),
      ]);
      const twice = await get(path, "MANAGER").expect(200);

      expect(before.body).toMatchObject({
        totalCents: 1_100_000,
        previousTotalCents: 100_000,
        byState: [
          { state: "PE", totalCents: 1_100_000, previousTotalCents: 100_000 },
        ],
        bySeller: [
          {
            seller: patricia,
            totalCents: 1_100_000,
            previousTotalCents: 100_000,
          },
        ],
        bySellerAndState: [
          {
            seller: patricia,
            state: "PE",
            totalCents: 1_100_000,
            previousTotalCents: 100_000,
          },
        ],
      });
      expect(after.body).toEqual({
        ...before.body,
        bySeller: [
          { seller: juliana, totalCents: 800_000, previousTotalCents: 100_000 },
          { seller: patricia, totalCents: 300_000, previousTotalCents: 0 },
        ],
        bySellerAndState: [
          {
            seller: juliana,
            state: "PE",
            totalCents: 800_000,
            previousTotalCents: 100_000,
          },
          {
            seller: patricia,
            state: "PE",
            totalCents: 300_000,
            previousTotalCents: 0,
          },
        ],
      });
      expect(after.body.week).toEqual({
        start: "2026-11-16",
        end: "2026-11-22",
      });
      const { bySeller, bySellerAndState } = after.body as Pick<
        WeeklyRevenue,
        "bySeller" | "bySellerAndState"
      >;
      for (const { seller, totalCents, previousTotalCents } of bySeller) {
        const states = bySellerAndState.filter((row) => row.seller === seller);
        expect(states.reduce((sum, row) => sum + row.totalCents, 0)).toBe(
          totalCents,
        );
        expect(
          states.reduce((sum, row) => sum + row.previousTotalCents, 0),
        ).toBe(previousTotalCents);
      }
      expect(twice.body).toEqual(after.body);
    } finally {
      await connected().customerSellerChange.deleteMany({
        where: { customerCode },
      });
      await connected().receivable.deleteMany({ where: { customerCode } });
      await connected().customer.delete({ where: { erpCode: customerCode } });
    }
  });

  it.each(["MANAGER", "FINANCE"])("answers 200 to %s", async (user) => {
    const response = await get(
      "/api/v1/sales-dashboard/weekly-revenue",
      user,
    ).expect(200);

    expect(response.body).toMatchObject({
      week: { start: "2026-11-23", end: "2026-11-29" },
      totalCents: 30_000,
    });
  });

  it.each(["SELLER_A", "ADMIN"])("refuses %s with 403", async (user) => {
    const response = await get(
      "/api/v1/sales-dashboard/weekly-revenue",
      user,
    ).expect(403);

    expect(response.type).toBe("application/problem+json");
    expect(response.body).not.toHaveProperty("totalCents");
  });

  it("refuses an anonymous caller with 401", async () => {
    const response = await get("/api/v1/sales-dashboard/weekly-revenue").expect(
      401,
    );

    expect(response.type).toBe("application/problem+json");
  });
});

describe("overdue customers access and portfolio", () => {
  const path = "/api/v1/sales-dashboard/overdue-customers";

  it("lists only seller A's customers to seller A", async () => {
    const response = await get(path, "SELLER_A").expect(200);

    expect(customerCodes(response.body)).toEqual(["C0001"]);
    expect(JSON.stringify(response.body)).not.toContain("Carla Menezes");
  });

  it("lists only seller B's customers to seller B", async () => {
    const response = await get(path, "SELLER_B").expect(200);

    expect(customerCodes(response.body)).toEqual(["C0002"]);
  });

  it("answers an empty list to a seller without a seller code", async () => {
    const response = await get(path, "SELLER_NONE").expect(200);

    expect(response.body).toEqual({ asOf: "2026-11-30", customers: [] });
  });

  it("ignores parameters that try to choose another portfolio", async () => {
    const response = await get(
      `${path}?seller=Carla%20Menezes&sellerCode=Carla%20Menezes`,
      "SELLER_A",
    ).expect(200);

    expect(customerCodes(response.body)).toEqual(["C0001"]);
  });

  it("follows a seller code changed between two requests", async () => {
    const before = await get(path, "SELLER_A").expect(200);
    await connected().user.update({
      where: { id: userIds.SELLER_A ?? "" },
      data: { sellerCode: "Carla Menezes" },
    });
    try {
      const after = await get(path, "SELLER_A").expect(200);

      expect(customerCodes(before.body)).toEqual(["C0001"]);
      expect(customerCodes(after.body)).toEqual(["C0002"]);
    } finally {
      await connected().user.update({
        where: { id: userIds.SELLER_A ?? "" },
        data: { sellerCode: "Juliana Freitas" },
      });
    }
  });

  it.each(["MANAGER", "FINANCE"])(
    "lists every portfolio to %s",
    async (user) => {
      const response = await get(path, user).expect(200);

      expect(customerCodes(response.body)).toEqual(["C0002", "C0001"]);
    },
  );

  it("refuses an administrator with 403", async () => {
    const response = await get(path, "ADMIN").expect(403);

    expect(response.type).toBe("application/problem+json");
    expect(response.body).not.toHaveProperty("customers");
  });

  it("refuses an anonymous caller with 401", async () => {
    const response = await get(path).expect(401);

    expect(response.type).toBe("application/problem+json");
  });
});

describe("Recife calendar through HTTP", () => {
  it("keeps the earlier week and today's date on Sunday night in Recife", async () => {
    const sundayApp = appAt(SUNDAY_22H_RECIFE);

    const revenue = await get(
      "/api/v1/sales-dashboard/weekly-revenue",
      "MANAGER",
      sundayApp,
    ).expect(200);
    const overdue = await get(
      "/api/v1/sales-dashboard/overdue-customers",
      "MANAGER",
      sundayApp,
    ).expect(200);

    expect(revenue.body).toMatchObject({
      week: { start: "2026-11-16", end: "2026-11-22" },
      previousWeek: { start: "2026-11-09", end: "2026-11-15" },
    });
    expect(overdue.body.asOf).toBe("2026-11-29");
  });

  it("starts the next week at midnight in Recife", async () => {
    const revenue = await get(
      "/api/v1/sales-dashboard/weekly-revenue",
      "MANAGER",
    ).expect(200);
    const overdue = await get(
      "/api/v1/sales-dashboard/overdue-customers",
      "MANAGER",
    ).expect(200);

    expect(revenue.body.week).toEqual({
      start: "2026-11-23",
      end: "2026-11-29",
    });
    expect(overdue.body.asOf).toBe("2026-11-30");
  });
});

describe("chosen week through HTTP", () => {
  // No spreadsheet receivable is loaded here: the week and its previous week
  // must both start on or after 2026-10-01, so the first week is 2026-10-12.
  it.each(["2026-10-05", "2026-09-28", "2026-09-21"])(
    "refuses %s without spreadsheet history, naming 2026-10-12",
    async (weekStart) => {
      const response = await get(
        `/api/v1/sales-dashboard/weekly-revenue?weekStart=${weekStart}`,
        "MANAGER",
      ).expect(400);

      expect(response.type).toBe("application/problem+json");
      expect(response.body.detail).toContain("2026-10-12");
      expect(response.body.reason).toBe("not_covered");
    },
  );

  it("accepts 2026-10-12 without spreadsheet history", async () => {
    const response = await get(
      "/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-10-12",
      "MANAGER",
    ).expect(200);

    expect(response.body.previousWeek.start).toBe("2026-10-05");
  });

  it.each([
    ["the week still open", "2026-11-23", SUNDAY_22H_RECIFE, "open"],
    ["a future week", "2026-12-07", MONDAY_00H_RECIFE, "open"],
    ["a Wednesday", "2026-11-25", MONDAY_00H_RECIFE, undefined],
  ])("refuses %s with 400", async (_label, weekStart, instant, reason) => {
    const response = await get(
      `/api/v1/sales-dashboard/weekly-revenue?weekStart=${weekStart}`,
      "MANAGER",
      appAt(instant),
    ).expect(400);

    expect(response.type).toBe("application/problem+json");
    expect(response.body.reason).toBe(reason);
  });

  it("accepts the earliest covered week", async () => {
    const response = await get(
      "/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-10-12",
      "FINANCE",
    ).expect(200);

    expect(response.body.previousWeek).toEqual({
      start: "2026-10-05",
      end: "2026-10-11",
    });
  });
});

describe("monthly revenue without spreadsheet history through HTTP", () => {
  // No spreadsheet receivable is loaded here, so the coverage starts on
  // 2026-10-01 and the earlier months are empty, not zero.
  interface Month {
    month: string;
    totalCents: number | null;
    previousYearCents: number | null;
  }

  function entry(body: unknown, month: string): Month | undefined {
    return (body as { months: Month[] }).months.find(
      (item) => item.month === month,
    );
  }

  it("answers null before 2026-10 and no comparison with an uncovered year", async () => {
    const response = await get(
      "/api/v1/sales-dashboard/monthly-revenue",
      "MANAGER",
    ).expect(200);

    expect(response.body).toMatchObject({
      currentMonth: "2026-11",
      coverageStart: "2026-10-01",
      historyPending: null,
    });
    expect(response.body.months).toHaveLength(23);
    for (const month of ["2025-01", "2026-03", "2026-09"])
      expect(entry(response.body, month)).toEqual({
        month,
        totalCents: null,
        previousYearCents: null,
      });
    expect(entry(response.body, "2026-10")).toEqual({
      month: "2026-10",
      totalCents: 0,
      previousYearCents: null,
    });
    expect(entry(response.body, "2026-11")).toEqual({
      month: "2026-11",
      totalCents: 30_000,
      previousYearCents: null,
    });
  });

  it("refuses 2026-03 as not covered, naming 2026-10, and answers 2026-10", async () => {
    const refused = await get(
      "/api/v1/sales-dashboard/monthly-revenue/2026-03",
      "MANAGER",
    ).expect(400);
    await get(
      "/api/v1/sales-dashboard/monthly-revenue/2026-10",
      "MANAGER",
    ).expect(200);

    expect(refused.type).toBe("application/problem+json");
    expect(refused.body.reason).toBe("not_covered");
    expect(refused.body.detail).toContain("2026-10");
    expect(refused.body).not.toHaveProperty("totalCents");
  });
});

describe("weeks from the spreadsheet history through HTTP", () => {
  // Synthetic spreadsheet receivables, removed afterwards so the other
  // blocks keep the coverage that starts on 2026-10-01.
  beforeAll(async () => {
    const history = [
      {
        number: 8001,
        customerCode: "C0001",
        amountCents: 15_230_000,
        issuedOn: "2026-09-22",
      },
      {
        number: 8002,
        customerCode: "C0002",
        amountCents: 1_000_000,
        issuedOn: "2026-09-15",
      },
    ];
    for (const row of history)
      await connected().historyReceivable.create({
        data: {
          number: row.number,
          customerCode: row.customerCode,
          orderNumber: `H-${String(row.number)}`,
          installment: "1/1",
          amountCents: row.amountCents,
          issuedOn: new Date(`${row.issuedOn}T00:00:00Z`),
          dueOn: new Date(`${row.issuedOn}T00:00:00Z`),
          paidOn: null,
          status: "PAGO",
          sourceFile: "titulos.csv",
          sourceLine: row.number,
          payloadDigest: "0".repeat(64),
        },
      });
  });

  afterAll(async () => {
    await connected().historyReceivable.deleteMany({});
  });

  it("answers a week before 2026-10-12 with the spreadsheet figures", async () => {
    const response = await get(
      "/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-09-21",
      "FINANCE",
    ).expect(200);

    expect(response.body).toMatchObject({
      week: { start: "2026-09-21", end: "2026-09-27" },
      previousWeek: { start: "2026-09-14", end: "2026-09-20" },
      totalCents: 15_230_000,
      previousTotalCents: 1_000_000,
    });
    expect(response.body.bySeller).toEqual([
      {
        seller: "Juliana Freitas",
        totalCents: 15_230_000,
        previousTotalCents: 0,
      },
      { seller: "Carla Menezes", totalCents: 0, previousTotalCents: 1_000_000 },
    ]);
  });

  it("accepts the week of the first loaded receivable and refuses the week before, naming its date", async () => {
    await get(
      "/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-09-14",
      "MANAGER",
    ).expect(200);
    const refused = await get(
      "/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-09-07",
      "MANAGER",
    ).expect(400);

    expect(refused.body.reason).toBe("not_covered");
    expect(refused.body.detail).toContain("2026-09-15");
  });

  it.each([
    ["2026-10-05", "2026-09-28"],
    ["2026-09-28", "2026-09-21"],
  ])(
    "accepts %s once the spreadsheet history is loaded",
    async (weekStart, previousStart) => {
      const response = await get(
        `/api/v1/sales-dashboard/weekly-revenue?weekStart=${weekStart}`,
        "MANAGER",
      ).expect(200);

      expect(response.body.previousWeek.start).toBe(previousStart);
    },
  );

  it.each(["SELLER_A", "ADMIN"])(
    "still refuses %s before reading any revenue",
    async (name) => {
      const response = await get(
        "/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-09-21",
        name,
      ).expect(403);

      expect(JSON.stringify(response.body)).not.toContain("15230000");
    },
  );
});

describe("monthly revenue through HTTP", () => {
  // Synthetic history, an ERP copy of title 51234 and a completed history
  // load, removed afterwards so the other blocks keep their data.
  beforeAll(async () => {
    const database = connected();
    await database.product.createMany({
      data: [
        ["P00001", "Cabos"],
        ["P00002", "Disjuntores"],
      ].map(([erpCode = "", category = ""]) => ({
        erpCode,
        description: `Synthetic ${erpCode}`,
        category,
        unit: "UN",
        listPriceCents: 100,
        active: true,
        erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
      })),
    });
    await database.historyOrder.create({
      data: {
        orderNumber: "40480",
        orderedOn: new Date("2026-03-02T00:00:00Z"),
        customerCode: "C0001",
        sellerCode: "Patricia Lins",
        cancelled: false,
        payloadDigest: "0".repeat(64),
      },
    });
    await database.historyOrderItem.createMany({
      data: [
        ["P00001", 2, 3_000, 1],
        ["P00002", 4, 1_000, 2],
      ].map(([productCode, quantity, unitPriceCents, sourceLine]) => ({
        sourceFile: "Pedidos 2025-2026 - Comercial.xlsx",
        sourceLine: Number(sourceLine),
        orderNumber: "40480",
        productCode: String(productCode),
        quantity: Number(quantity),
        unit: "UN",
        unitPriceCents: Number(unitPriceCents),
        totalCents: Number(quantity) * Number(unitPriceCents),
        identityDigest: String(sourceLine).padStart(64, "0"),
        payloadDigest: "0".repeat(64),
      })),
    });
    const history: [number, string, number, string, string][] = [
      [8_100, "C0002", 2_500, "2025-01-06", "40479"],
      [8_101, "C0001", 10_001, "2026-03-05", "40480"],
      [8_102, "C0002", 5_000, "2026-03-20", "40481"],
      [51_234, "C0001", 70_000, "2026-09-30", "40482"],
      [8_103, "C0002", 3_000, "2026-09-10", "40483"],
    ];
    for (const [
      number,
      customerCode,
      amountCents,
      issuedOn,
      orderNumber,
    ] of history)
      await database.historyReceivable.create({
        data: {
          number,
          customerCode,
          orderNumber,
          installment: "1/1",
          amountCents,
          issuedOn: new Date(`${issuedOn}T00:00:00Z`),
          dueOn: new Date(`${issuedOn}T00:00:00Z`),
          paidOn: null,
          status: "PAGO",
          sourceFile: "titulos.csv",
          sourceLine: number,
          payloadDigest: "0".repeat(64),
        },
      });
    await database.receivable.create({
      data: {
        erpNumber: 51_234,
        customerCode: "C0001",
        erpOrderNumber: 51_234,
        installment: "1/1",
        amountCents: 72_000,
        issuedOn: new Date("2026-10-02T00:00:00Z"),
        dueOn: new Date("2026-12-31T00:00:00Z"),
        paidOn: null,
        status: "EM_ABERTO",
        erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
      },
    });
    const run = await database.syncRun.create({
      data: {
        kind: "history_load",
        startedAt: new Date("2026-11-29T10:00:00Z"),
        endedAt: new Date("2026-11-29T10:05:00Z"),
        result: "completed",
      },
    });
    await database.historyLoadCount.createMany({
      data: (
        [
          ["Clientes - Comercial.xlsx", 3],
          ["Pedidos 2025-2026 - Comercial.xlsx", 5],
          ["titulos.csv", 4],
        ] as const
      ).map(([sourceFile, pending]) => ({
        runId: run.id,
        generationDigest: "1".repeat(64),
        sourceFile,
        read: 10 + pending,
        loaded: 10,
        discarded: 0,
        pending,
        corrected: 0,
      })),
    });
  });

  afterAll(async () => {
    const database = connected();
    await database.historyLoadCount.deleteMany({});
    await database.syncRun.deleteMany({ where: { kind: "history_load" } });
    await database.receivable.delete({ where: { erpNumber: 51_234 } });
    await database.historyReceivable.deleteMany({});
    await database.historyOrderItem.deleteMany({});
    await database.historyOrder.deleteMany({});
    await database.product.deleteMany({});
  });

  interface Month {
    month: string;
    totalCents: number | null;
    previousYearCents: number | null;
  }

  function monthOf(body: unknown, month: string): Month | undefined {
    return (body as { months: Month[] }).months.find(
      (entry) => entry.month === month,
    );
  }

  it("answers the series from 2025-01 to the current month with the pending count", async () => {
    const response = await get(
      "/api/v1/sales-dashboard/monthly-revenue",
      "MANAGER",
    ).expect(200);

    expect(response.body).toMatchObject({
      currentMonth: "2026-11",
      currentMonthPartial: true,
      coverageStart: "2025-01-06",
      historyPending: 4,
    });
    expect(response.body.months).toHaveLength(23);
    expect(monthOf(response.body, "2025-01")).toEqual({
      month: "2025-01",
      totalCents: 2_500,
      previousYearCents: null,
    });
    expect(monthOf(response.body, "2025-03")).toEqual({
      month: "2025-03",
      totalCents: 0,
      previousYearCents: null,
    });
    expect(monthOf(response.body, "2026-03")).toEqual({
      month: "2026-03",
      totalCents: 15_001,
      previousYearCents: 0,
    });
    expect(monthOf(response.body, "2026-11")?.totalCents).toBe(30_000);
  });

  it("counts title 51234 once, in October with the ERP amount, in the series and in the detail", async () => {
    const series = await get(
      "/api/v1/sales-dashboard/monthly-revenue",
      "MANAGER",
    ).expect(200);
    const september = await get(
      "/api/v1/sales-dashboard/monthly-revenue/2026-09",
      "MANAGER",
    ).expect(200);
    const october = await get(
      "/api/v1/sales-dashboard/monthly-revenue/2026-10",
      "MANAGER",
    ).expect(200);

    expect(monthOf(series.body, "2026-09")?.totalCents).toBe(3_000);
    expect(monthOf(series.body, "2026-10")?.totalCents).toBe(72_000);
    expect(september.body.totalCents).toBe(3_000);
    expect(october.body).toEqual({
      month: "2026-10",
      totalCents: 72_000,
      bySeller: [{ seller: "Juliana Freitas", totalCents: 72_000 }],
      byCategory: null,
    });
  });

  it("splits a history month by seller and by category, both adding up to the total", async () => {
    const response = await get(
      "/api/v1/sales-dashboard/monthly-revenue/2026-03",
      "FINANCE",
    ).expect(200);

    expect(response.body).toEqual({
      month: "2026-03",
      totalCents: 15_001,
      bySeller: [
        { seller: "Juliana Freitas", totalCents: 10_001 },
        { seller: "Carla Menezes", totalCents: 5_000 },
      ],
      byCategory: [
        { category: "Cabos", totalCents: 6_001 },
        { category: "Sem categoria", totalCents: 5_000 },
        { category: "Disjuntores", totalCents: 4_000 },
      ],
    });
  });

  it.each([
    "/api/v1/sales-dashboard/monthly-revenue",
    "/api/v1/sales-dashboard/monthly-revenue/2026-03",
  ])("gives the manager and finance the same figures on %s", async (path) => {
    const manager = await get(path, "MANAGER").expect(200);
    const finance = await get(path, "FINANCE").expect(200);

    expect(finance.body).toEqual(manager.body);
  });

  it.each([
    ["SELLER_A", "/api/v1/sales-dashboard/monthly-revenue"],
    ["ADMIN", "/api/v1/sales-dashboard/monthly-revenue"],
    ["SELLER_A", "/api/v1/sales-dashboard/monthly-revenue/2026-03"],
    ["ADMIN", "/api/v1/sales-dashboard/monthly-revenue/2026-03"],
  ])("refuses %s with 403 on %s", async (name, path) => {
    const response = await get(path, name).expect(403);

    expect(response.type).toBe("application/problem+json");
    expect(response.body).not.toHaveProperty("months");
    expect(response.body).not.toHaveProperty("totalCents");
    expect(JSON.stringify(response.body)).not.toContain("15001");
  });

  it.each([
    "/api/v1/sales-dashboard/monthly-revenue",
    "/api/v1/sales-dashboard/monthly-revenue/2026-03",
  ])("refuses an anonymous caller with 401 on %s", async (path) => {
    const response = await get(path).expect(401);

    expect(response.type).toBe("application/problem+json");
  });

  it("refuses a malformed month with validation Problem Details", async () => {
    const response = await get(
      "/api/v1/sales-dashboard/monthly-revenue/2026-13",
      "MANAGER",
    ).expect(400);

    expect(response.body.errors).toEqual(expect.any(Array));
    expect(response.body).not.toHaveProperty("reason");
  });

  it.each(["2024-12", "2026-12"])(
    "refuses %s, outside 2025-01 to the current month, as not covered",
    async (month) => {
      const response = await get(
        `/api/v1/sales-dashboard/monthly-revenue/${month}`,
        "MANAGER",
      ).expect(400);

      expect(response.body.reason).toBe("not_covered");
      expect(response.body).not.toHaveProperty("totalCents");
    },
  );

  it("answers the first month of the series, partial from the first loaded receivable, and the current month", async () => {
    const first = await get(
      "/api/v1/sales-dashboard/monthly-revenue/2025-01",
      "MANAGER",
    ).expect(200);
    const current = await get(
      "/api/v1/sales-dashboard/monthly-revenue/2026-11",
      "MANAGER",
    ).expect(200);

    expect(first.body).toEqual({
      month: "2025-01",
      totalCents: 2_500,
      bySeller: [{ seller: "Carla Menezes", totalCents: 2_500 }],
      byCategory: [{ category: "Sem categoria", totalCents: 2_500 }],
    });
    expect(current.body).toMatchObject({
      month: "2026-11",
      totalCents: 30_000,
      byCategory: null,
    });
  });

  it("keeps a seller whose month turns negative after an ERP reversal, matching the series", async () => {
    // C0002 (Carla Menezes) holds 20000 cents in 2026-11; the reversal makes
    // her month -5000 while Juliana Freitas keeps 10000.
    await connected().receivable.create({
      data: {
        erpNumber: 990,
        customerCode: "C0002",
        erpOrderNumber: 990,
        installment: "1/1",
        amountCents: -25_000,
        issuedOn: new Date("2026-11-20T00:00:00Z"),
        dueOn: new Date("2026-12-31T00:00:00Z"),
        paidOn: null,
        status: "EM_ABERTO",
        erpUpdatedAt: new Date("2026-11-21T12:00:00Z"),
      },
    });
    try {
      const series = await get(
        "/api/v1/sales-dashboard/monthly-revenue",
        "MANAGER",
      ).expect(200);
      const november = await get(
        "/api/v1/sales-dashboard/monthly-revenue/2026-11",
        "MANAGER",
      ).expect(200);

      expect(monthOf(series.body, "2026-11")?.totalCents).toBe(5_000);
      expect(november.body).toEqual({
        month: "2026-11",
        totalCents: 5_000,
        bySeller: [
          { seller: "Juliana Freitas", totalCents: 10_000 },
          { seller: "Carla Menezes", totalCents: -5_000 },
        ],
        byCategory: null,
      });
    } finally {
      await connected().receivable.delete({ where: { erpNumber: 990 } });
    }
  });

  it("splits the month detail by the seller at issue after a transfer, with the same total in the series", async () => {
    const customerCode = "SURUBIM";
    const juliana = "Juliana Freitas";
    const patricia = "Patrícia";
    await connected().customer.create({
      data: {
        erpCode: customerCode,
        companyName: `Synthetic ${customerCode}`,
        cnpj: "00000000000191",
        city: "Surubim",
        state: "PE",
        segment: "Construtora",
        creditLimitCents: 5_000_000,
        sellerCode: patricia,
        registeredOn: new Date("2025-01-01T00:00:00Z"),
        status: "ATIVO",
        erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
      },
    });
    try {
      await connected().receivable.createMany({
        data: [
          { erpNumber: 820, amountCents: 800_000, day: "2026-11-17" },
          { erpNumber: 821, amountCents: 300_000, day: "2026-11-21" },
        ].map(({ erpNumber, amountCents, day }) => ({
          erpNumber,
          customerCode,
          erpOrderNumber: erpNumber,
          installment: "1/1",
          amountCents,
          issuedOn: new Date(`${day}T00:00:00Z`),
          dueOn: new Date("2026-12-31T00:00:00Z"),
          status: "EM_ABERTO",
          erpUpdatedAt: new Date("2026-11-23T12:00:00Z"),
        })),
      });
      const detailPath = "/api/v1/sales-dashboard/monthly-revenue/2026-11";
      const seriesPath = "/api/v1/sales-dashboard/monthly-revenue";
      const before = await get(detailPath, "MANAGER").expect(200);
      const seriesBefore = await get(seriesPath, "MANAGER").expect(200);

      await connected().customerSellerChange.create({
        data: {
          customerCode,
          previousSellerCode: juliana,
          newSellerCode: patricia,
          erpChangedAt: new Date("2026-11-20T12:00:00Z"),
          detectedAt: new Date("2026-11-21T12:00:00Z"),
        },
      });
      const after = await get(detailPath, "MANAGER").expect(200);
      const seriesAfter = await get(seriesPath, "MANAGER").expect(200);

      // November also holds 10000 cents of C0001 (Juliana Freitas) and 20000
      // cents of C0002 (Carla Menezes), both without a transfer.
      expect(before.body).toEqual({
        month: "2026-11",
        totalCents: 1_130_000,
        bySeller: [
          { seller: patricia, totalCents: 1_100_000 },
          { seller: "Carla Menezes", totalCents: 20_000 },
          { seller: juliana, totalCents: 10_000 },
        ],
        byCategory: null,
      });
      expect(after.body).toEqual({
        ...before.body,
        bySeller: [
          { seller: juliana, totalCents: 810_000 },
          { seller: patricia, totalCents: 300_000 },
          { seller: "Carla Menezes", totalCents: 20_000 },
        ],
      });
      expect(monthOf(seriesBefore.body, "2026-11")?.totalCents).toBe(1_130_000);
      expect(seriesAfter.body).toEqual(seriesBefore.body);
    } finally {
      await connected().customerSellerChange.deleteMany({
        where: { customerCode },
      });
      await connected().receivable.deleteMany({ where: { customerCode } });
      await connected().customer.delete({ where: { erpCode: customerCode } });
    }
  });

  it("keeps the month figures, seller and category names and the token out of the request log", async () => {
    let output = "";
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        output += String(chunk);
        callback();
      },
    });
    const logger = logging.createLogger({ LOG_LEVEL: "info" }, destination);
    const spy = vi.spyOn(logging, "createLogger").mockReturnValue(logger);
    try {
      const loggedApp = appAt(MONDAY_00H_RECIFE);
      const series = await get(
        "/api/v1/sales-dashboard/monthly-revenue",
        "MANAGER",
        loggedApp,
      ).expect(200);
      const march = await get(
        "/api/v1/sales-dashboard/monthly-revenue/2026-03",
        "MANAGER",
        loggedApp,
      ).expect(200);

      expect(JSON.stringify(series.body)).toContain("15001");
      expect(march.body.bySeller).toContainEqual({
        seller: "Juliana Freitas",
        totalCents: 10_001,
      });
      expect(march.body.byCategory).toEqual(
        expect.arrayContaining([
          { category: "Cabos", totalCents: 6_001 },
          { category: "Disjuntores", totalCents: 4_000 },
          { category: "Sem categoria", totalCents: 5_000 },
        ]),
      );
    } finally {
      spy.mockRestore();
    }

    expect(output).toContain("/api/v1/sales-dashboard/monthly-revenue/2026-03");
    expect(output).toContain('"method":"GET"');
    expect(output).toContain('"statusCode":200');
    for (const secret of [
      "15001",
      "10001",
      "6001",
      "4000",
      "5000",
      "Juliana Freitas",
      "Carla Menezes",
      "Cabos",
      "Disjuntores",
      "Sem categoria",
      tokens.MANAGER ?? "missing-token",
    ])
      expect(withoutLogNoise(output)).not.toContain(secret);
  });
});

describe("request logs", () => {
  it("keep business data, query values and tokens out of the log", async () => {
    let output = "";
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        output += String(chunk);
        callback();
      },
    });
    const logger = logging.createLogger({ LOG_LEVEL: "info" }, destination);
    vi.spyOn(logging, "createLogger").mockReturnValue(logger);
    const loggedApp = appAt(MONDAY_00H_RECIFE);
    // A receivable issued in the chosen week, due later, so the revenue
    // response carries a figure without changing the overdue list.
    await connected().receivable.create({
      data: {
        erpNumber: 900,
        customerCode: "C0001",
        erpOrderNumber: 900,
        installment: "1/1",
        amountCents: 7_777,
        issuedOn: new Date("2026-11-10T00:00:00Z"),
        dueOn: new Date("2026-12-31T00:00:00Z"),
        paidOn: null,
        status: "EM_ABERTO",
        erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
      },
    });
    try {
      const revenue = await get(
        "/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-11-09",
        "MANAGER",
        loggedApp,
      ).expect(200);
      await get(
        "/api/v1/sales-dashboard/overdue-customers",
        "MANAGER",
        loggedApp,
      ).expect(200);
      const monthly = await get(
        "/api/v1/sales-dashboard/monthly-revenue",
        "MANAGER",
        loggedApp,
      ).expect(200);
      const november = await get(
        "/api/v1/sales-dashboard/monthly-revenue/2026-11",
        "MANAGER",
        loggedApp,
      ).expect(200);

      expect(revenue.body.totalCents).toBe(7_777);
      expect(november.body.totalCents).toBe(37_777);
      expect(november.body.bySeller).toContainEqual({
        seller: "Juliana Freitas",
        totalCents: 17_777,
      });
      expect(JSON.stringify(monthly.body)).toContain("37777");
    } finally {
      await connected().receivable.delete({ where: { erpNumber: 900 } });
    }

    expect(output).toContain("/api/v1/sales-dashboard/weekly-revenue");
    expect(output).toContain("/api/v1/sales-dashboard/overdue-customers");
    expect(output).toContain("/api/v1/sales-dashboard/monthly-revenue");
    for (const secret of [
      "37777",
      "17777",
      "Carla Menezes",
      "2026-11-09",
      "Synthetic C0001",
      "Juliana Freitas",
      "7777",
      "20000",
      tokens.MANAGER ?? "missing-token",
    ])
      expect(withoutLogNoise(output)).not.toContain(secret);
  });
});

describe("existing routes after the new mount", () => {
  it("still answers the session and synchronization status routes", async () => {
    await get("/api/v1/auth/me", "MANAGER").expect(200);
    await get("/api/v1/erp-sync/status", "MANAGER").expect(200);
  });
});
