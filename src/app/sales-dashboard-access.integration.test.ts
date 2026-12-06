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
  it("documents ERP and spreadsheet seller attribution separately", async () => {
    const response = await get("/openapi.json").expect(200);
    const document = response.body as {
      paths: Record<string, { get: { description: string } }>;
    };
    const description =
      document.paths["/api/v1/sales-dashboard/weekly-revenue"]?.get.description;
    expect(description).toMatch(/ERP titles.*seller.*issue date/i);
    expect(description).toMatch(/spreadsheet titles.*current seller/i);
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
      });
      expect(after.body).toEqual({
        ...before.body,
        bySeller: [
          { seller: juliana, totalCents: 800_000, previousTotalCents: 100_000 },
          { seller: patricia, totalCents: 300_000, previousTotalCents: 0 },
        ],
      });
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

      expect(revenue.body.totalCents).toBe(7_777);
    } finally {
      await connected().receivable.delete({ where: { erpNumber: 900 } });
    }

    expect(output).toContain("/api/v1/sales-dashboard/weekly-revenue");
    expect(output).toContain("/api/v1/sales-dashboard/overdue-customers");
    for (const secret of [
      "2026-11-09",
      "Synthetic C0001",
      "Juliana Freitas",
      "7777",
      "20000",
      tokens.MANAGER ?? "missing-token",
    ])
      expect(output).not.toContain(secret);
  });
});

describe("existing routes after the new mount", () => {
  it("still answers the session and synchronization status routes", async () => {
    await get("/api/v1/auth/me", "MANAGER").expect(200);
    await get("/api/v1/erp-sync/status", "MANAGER").expect(200);
  });
});
