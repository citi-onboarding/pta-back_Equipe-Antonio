import { createHash, randomBytes } from "node:crypto";

import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { createChurnScoresImportRepository } from "../modules/churn-risk/churn-risk.repository.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import type {
  CustomerStatus,
  Role,
} from "../shared/database/generated/enums.js";
import { createApp } from "./create-app.js";

// 2026-12-07 in Recife.
const NOW = new Date("2026-12-07T15:00:00Z");
// The clock the app reads; a case may move it forward. Reset before each case.
let clock = NOW;

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let app: ReturnType<typeof createApp>;
const tokens: Record<string, string> = {};
const userIds: Record<string, string> = {};

function connected(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

const day = (value: string) => new Date(`${value}T00:00:00Z`);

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

async function addCustomer(
  erpCode: string,
  {
    sellerCode = "Juliana Freitas",
    segment = "Revenda",
    status = "ATIVO",
  }: {
    sellerCode?: string;
    segment?: string;
    status?: CustomerStatus;
  } = {},
) {
  await connected().customer.create({
    data: {
      erpCode,
      companyName: `Synthetic ${erpCode}`,
      cnpj: "00000000000191",
      city: "Recife",
      state: "PE",
      segment,
      creditLimitCents: 5_000_000,
      sellerCode,
      registeredOn: day("2025-01-01"),
      status,
      erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
    },
  });
}

let titleNumber = 0;

/** A title in the source that bills that day: ERP from 2026-10-01 on. */
async function addTitle(
  customerCode: string,
  issuedOn: string,
  amountCents = 1_000,
  number = (titleNumber += 1),
  source = issuedOn >= "2026-10-01" ? "erp" : "history",
) {
  const common = {
    customerCode,
    installment: "1/1",
    amountCents,
    issuedOn: day(issuedOn),
    dueOn: day(issuedOn),
    paidOn: null,
    status: "EM_ABERTO" as const,
  };
  if (source === "erp") {
    await connected().receivable.create({
      data: {
        ...common,
        erpNumber: number,
        erpOrderNumber: number,
        erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
      },
    });
    return;
  }
  await connected().historyReceivable.create({
    data: {
      ...common,
      number,
      orderNumber: `H-${String(number)}`,
      sourceFile: "titulos.csv",
      sourceLine: number + 1,
      payloadDigest: "0".repeat(64),
    },
  });
}

async function importScores(
  scores: [string, "high" | "medium" | "low"][],
  scoredOn = "2026-12-01",
) {
  await createChurnScoresImportRepository(connected()).replaceScores(
    scores.map(([customerCode, band]) => ({
      customerCode,
      band,
      mainReason: `Motivo ${customerCode}`,
      scoredOn,
    })),
    NOW,
  );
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
  app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      LOG_LEVEL: "silent",
    }),
    churnRisk: { now: () => clock },
  });
}, 120_000);

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  clock = NOW;
  await connected()
    .$executeRaw`TRUNCATE churn_scores, churn_contacts, contracts, order_status_changes, order_items, order_imports, order_import_lines, order_import_reviews, orders, receivables, history_receivables, customers`;
});

function get(user: string, query = "") {
  return request(app)
    .get(`/api/v1/churn-risk${query}`)
    .set("Authorization", `Bearer ${tokens[user] ?? ""}`);
}

interface ListBody {
  source: string;
  scoredOn: string;
  counts: { high: number; medium: number };
  customers: {
    customerCode: string;
    band: string;
    mainReason: string;
    lastPurchaseOn: string | null;
    revenue12mCents: number;
    contactedAt: string | null;
  }[];
}

async function list(user: string, query = ""): Promise<ListBody> {
  const response = await get(user, query);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body as ListBody;
}

const codesOf = (body: ListBody) =>
  body.customers.map((entry) => entry.customerCode);

describe("days rule (T02)", () => {
  it("classifies active customers by days since the last title, up to 89", async () => {
    const titles: [string, string][] = [
      ["D29", "2026-11-08"],
      ["D30", "2026-11-07"],
      ["D59", "2026-10-09"],
      ["D60", "2026-10-08"],
      ["D89", "2026-09-09"],
      ["D90", "2026-09-08"],
      ["D95", "2026-09-03"],
    ];
    for (const [code, issuedOn] of titles) {
      await addCustomer(code);
      await addTitle(code, issuedOn);
    }
    await addCustomer("NEVER");
    await addCustomer("BLOCKED", { status: "BLOQUEADO" });
    await addCustomer("INACTIVE", { status: "INATIVO" });
    await addTitle("BLOCKED", "2026-09-28");
    await addTitle("INACTIVE", "2026-09-28");

    const body = await list("MANAGER");

    expect(body).toMatchObject({
      asOf: "2026-12-07",
      source: "days_rule",
      scoredOn: "2026-12-07",
      counts: { high: 2, medium: 2 },
    });
    expect(
      body.customers.map((entry) => [entry.customerCode, entry.band]),
    ).toEqual([
      ["D89", "high"],
      ["D60", "high"],
      ["D59", "medium"],
      ["D30", "medium"],
    ]);
    expect(body.customers[0]?.mainReason).toBe("Sem comprar há 89 dias");
  });
});

describe("last purchase and twelve-month revenue (T03)", () => {
  it("counts each billed title once inside the window", async () => {
    await addCustomer("C1");
    // ERP title, and the spreadsheet row that repeats it.
    await addTitle("C1", "2026-10-02", 100, 9001);
    await addTitle("C1", "2026-09-20", 200, 9001, "history");
    // Spreadsheet title before the ERP start.
    await addTitle("C1", "2026-09-10", 400);
    // Exactly one year before is out; the day after is in.
    await addTitle("C1", "2025-12-07", 800);
    await addTitle("C1", "2025-12-08", 1_600);
    // Dated after today.
    await addTitle("C1", "2026-12-08", 3_200);

    const body = await list("MANAGER");

    expect(body.customers).toMatchObject([
      {
        customerCode: "C1",
        lastPurchaseOn: "2026-10-02",
        revenue12mCents: 2_100,
        contactedAt: null,
      },
    ]);
  });
});

describe("imported model scores (T04, T17)", () => {
  it("serves the stored band and reason of active high and medium customers", async () => {
    for (const code of ["HIGH", "MEDIUM", "LOW", "UNSCORED"])
      await addCustomer(code);
    await addCustomer("BLOCKED", { status: "BLOQUEADO" });
    // By days these would be absent (HIGH) or high (LOW and UNSCORED).
    await addTitle("HIGH", "2026-12-06");
    await addTitle("LOW", "2026-09-20");
    await addTitle("UNSCORED", "2026-09-20");
    await importScores([
      ["HIGH", "high"],
      ["MEDIUM", "medium"],
      ["LOW", "low"],
      ["BLOCKED", "high"],
    ]);

    const body = await list("MANAGER");

    expect(body).toMatchObject({
      source: "model",
      scoredOn: "2026-12-01",
      counts: { high: 1, medium: 1 },
    });
    expect(body.customers).toMatchObject([
      {
        customerCode: "HIGH",
        band: "high",
        mainReason: "Motivo HIGH",
        lastPurchaseOn: "2026-12-06",
        revenue12mCents: 1_000,
      },
      {
        customerCode: "MEDIUM",
        band: "medium",
        mainReason: "Motivo MEDIUM",
        lastPurchaseOn: null,
        revenue12mCents: 0,
      },
    ]);
  });

  it("keeps the model date when the filters match no customer", async () => {
    await addCustomer("HIGH");
    await importScores([["HIGH", "high"]]);

    await expect(list("MANAGER", "?segment=Nenhum")).resolves.toMatchObject({
      source: "model",
      scoredOn: "2026-12-01",
      counts: { high: 0, medium: 0 },
      customers: [],
    });
  });
});

describe("filters (T05)", () => {
  beforeEach(async () => {
    await addCustomer("A-HIGH");
    await addCustomer("A-MEDIUM");
    await addCustomer("A-OTHER-SEGMENT", { segment: "Construtora" });
    await addCustomer("B-HIGH", { sellerCode: "Carla Menezes" });
    await importScores([
      ["A-HIGH", "high"],
      ["A-MEDIUM", "medium"],
      ["A-OTHER-SEGMENT", "high"],
      ["B-HIGH", "high"],
    ]);
  });

  it("filters by seller, segment and band, counting before the band", async () => {
    const body = await list(
      "MANAGER",
      "?seller=Juliana%20Freitas&segment=Revenda&band=high",
    );

    expect(codesOf(body)).toEqual(["A-HIGH"]);
    expect(body.counts).toEqual({ high: 1, medium: 1 });
  });

  it.each([
    "?band=low",
    "?band=urgent",
    "?band=",
    "?seller=",
    "?segment=",
    "?seller=a&seller=b",
    "?band=high&band=medium",
    "?segment=a&segment=b",
    `?seller=${"a".repeat(121)}`,
    `?segment=${"a".repeat(121)}`,
  ])("answers 400 to %s", async (query) => {
    const response = await get("MANAGER", query);

    expect(response.status).toBe(400);
  });

  it.each(["seller", "segment"])("accepts a 120-character %s", async (name) => {
    const body = await list("MANAGER", `?${name}=${"a".repeat(120)}`);

    expect(body.customers).toEqual([]);
  });
});

describe("portfolio (T06)", () => {
  async function twoPortfolios() {
    await addCustomer("A1");
    await addCustomer("A2");
    await addCustomer("B1", { sellerCode: "Carla Menezes" });
    await addTitle("A1", "2026-09-20");
    await addTitle("A2", "2026-10-20");
    await addTitle("B1", "2026-09-20");
  }

  it("gives each seller only the own customers and counts", async () => {
    await twoPortfolios();

    const a = await list("SELLER_A");
    const b = await list("SELLER_B");
    const manager = await list("MANAGER");

    expect(codesOf(a)).toEqual(["A1", "A2"]);
    expect(a.counts).toEqual({ high: 1, medium: 1 });
    expect(codesOf(b)).toEqual(["B1"]);
    expect(b.counts).toEqual({ high: 1, medium: 0 });
    expect(codesOf(manager)).toEqual(["A1", "B1", "A2"]);
  });

  it("gives nothing to a seller user without a seller code", async () => {
    await twoPortfolios();

    const body = await list("SELLER_NONE");

    expect(body.customers).toEqual([]);
    expect(body.counts).toEqual({ high: 0, medium: 0 });
  });

  it("does not widen the portfolio through the seller filter", async () => {
    await twoPortfolios();

    const body = await list("SELLER_A", "?seller=Carla%20Menezes");

    expect(body.customers).toEqual([]);
    expect(body.counts).toEqual({ high: 0, medium: 0 });
  });

  it("stays on the model for a seller whose customers have no score", async () => {
    await twoPortfolios();
    await importScores([["B1", "high"]]);

    await expect(list("SELLER_A")).resolves.toMatchObject({
      source: "model",
      scoredOn: "2026-12-01",
      counts: { high: 0, medium: 0 },
      customers: [],
    });
  });
});

describe("roles (T08)", () => {
  it.each(["FINANCE", "ADMIN"])("answers 403 to %s", async (user) => {
    const response = await get(user);

    expect(response.status).toBe(403);
  });

  it("answers 401 without a session", async () => {
    const response = await request(app).get("/api/v1/churn-risk");

    expect(response.status).toBe(401);
  });
});

function post(user: string, customerCode: string) {
  return request(app)
    .post(`/api/v1/churn-risk/${customerCode}/contact`)
    .set("Authorization", `Bearer ${tokens[user] ?? ""}`);
}

async function storedContacts() {
  const rows = await connected().churnContact.findMany({
    orderBy: { id: "asc" },
  });
  return rows.map((row) => [row.customerCode, row.userId]);
}

describe("contact made (T10)", () => {
  it("records each mark with its user and lists the latest", async () => {
    await addCustomer("A1");
    await addTitle("A1", "2026-09-20");

    const first = await post("SELLER_A", "A1");
    expect(first.status).toBe(201);
    expect(first.body).toEqual({
      customerCode: "A1",
      contactedAt: NOW.toISOString(),
    });
    // An older mark must not replace the latest one in the list.
    await connected().churnContact.create({
      data: {
        customerCode: "A1",
        userId: userIds.SELLER_A ?? "",
        contactedAt: new Date("2026-11-01T12:00:00Z"),
      },
    });
    expect((await post("MANAGER", "A1")).status).toBe(201);
    expect((await post("MANAGER", "A1")).status).toBe(201);

    expect(await storedContacts()).toEqual([
      ["A1", userIds.SELLER_A],
      ["A1", userIds.SELLER_A],
      ["A1", userIds.MANAGER],
      ["A1", userIds.MANAGER],
    ]);
    const body = await list("SELLER_A");
    expect(body.customers[0]?.contactedAt).toBe(NOW.toISOString());
  });
});

describe("contact refused (T07)", () => {
  beforeEach(async () => {
    await addCustomer("A1");
    await addCustomer("B1", { sellerCode: "Carla Menezes" });
    await addTitle("A1", "2026-09-20");
  });

  const problemOf = (body: Record<string, unknown>) => ({
    ...body,
    instance: undefined,
    requestId: undefined,
  });

  it("answers another portfolio and an unknown code alike", async () => {
    const foreign = await post("SELLER_A", "B1");
    const unknown = await post("SELLER_A", "NOPE");

    expect(foreign.status).toBe(404);
    expect(foreign.body).toMatchObject({ detail: "Customer was not found." });
    expect(unknown.status).toBe(404);
    expect(problemOf(unknown.body as Record<string, unknown>)).toEqual(
      problemOf(foreign.body as Record<string, unknown>),
    );
    expect(await storedContacts()).toEqual([]);
  });

  it.each([
    ["SELLER_NONE", "A1"],
    ["MANAGER", "NOPE"],
    ["MANAGER", "C".repeat(64)],
  ])("answers 404 to %s marking %s", async (user, code) => {
    const response = await post(user, code);

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ detail: "Customer was not found." });
    expect(await storedContacts()).toEqual([]);
  });

  it("answers 400 to a 65-character code", async () => {
    const response = await post("MANAGER", "C".repeat(65));

    expect(response.status).toBe(400);
    expect(await storedContacts()).toEqual([]);
  });

  it("checks the portfolio at the time of the mark", async () => {
    expect(codesOf(await list("SELLER_A"))).toEqual(["A1"]);
    await connected().customer.update({
      where: { erpCode: "A1" },
      data: { sellerCode: "Carla Menezes" },
    });

    const response = await post("SELLER_A", "A1");

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ detail: "Customer was not found." });
    expect(await storedContacts()).toEqual([]);
  });
});

describe("contact roles (T08)", () => {
  beforeEach(async () => {
    await addCustomer("A1");
  });

  it.each(["FINANCE", "ADMIN"])("answers 403 to %s", async (user) => {
    const response = await post(user, "A1");

    expect(response.status).toBe(403);
    expect(await storedContacts()).toEqual([]);
  });

  it("answers 401 without a session", async () => {
    const response = await request(app).post("/api/v1/churn-risk/A1/contact");

    expect(response.status).toBe(401);
    expect(await storedContacts()).toEqual([]);
  });
});

function unmark(user: string, customerCode: string) {
  return request(app)
    .delete(`/api/v1/churn-risk/${customerCode}/contact`)
    .set("Authorization", `Bearer ${tokens[user] ?? ""}`);
}

const contactOf = async (user: string, customerCode: string) =>
  (await list(user)).customers.find(
    (entry) => entry.customerCode === customerCode,
  )?.contactedAt;

describe("contact unmarked (T18)", () => {
  beforeEach(async () => {
    await addCustomer("A1");
    await addTitle("A1", "2026-09-20");
  });

  it("lets the owner mark and unmark, keeping every mark stored", async () => {
    expect((await post("SELLER_A", "A1")).status).toBe(201);
    expect((await post("MANAGER", "A1")).status).toBe(201);

    const response = await unmark("SELLER_A", "A1");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ customerCode: "A1", contactedAt: null });
    expect(await contactOf("SELLER_A", "A1")).toBeNull();
    expect(await contactOf("MANAGER", "A1")).toBeNull();
    // The marks stay as history; only the list stops showing them.
    expect(await storedContacts()).toEqual([
      ["A1", userIds.SELLER_A],
      ["A1", userIds.MANAGER],
    ]);
  });

  it("shows a new mark made after the unmark", async () => {
    expect((await post("SELLER_A", "A1")).status).toBe(201);
    expect((await unmark("SELLER_A", "A1")).status).toBe(200);

    expect((await post("SELLER_A", "A1")).status).toBe(201);

    expect(await contactOf("SELLER_A", "A1")).toBe(NOW.toISOString());
  });

  it("lets the manager unmark any customer", async () => {
    await addCustomer("B1", { sellerCode: "Carla Menezes" });
    await addTitle("B1", "2026-09-20");
    expect((await post("SELLER_B", "B1")).status).toBe(201);

    const response = await unmark("MANAGER", "B1");

    expect(response.status).toBe(200);
    expect(await contactOf("SELLER_B", "B1")).toBeNull();
  });

  it("answers 200 to an unmark with nothing to clear, again and again", async () => {
    const first = await unmark("SELLER_A", "A1");
    const second = await unmark("SELLER_A", "A1");

    expect(first.status).toBe(200);
    expect(first.body).toEqual({ customerCode: "A1", contactedAt: null });
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await storedContacts()).toEqual([]);
  });

  it("keeps who cleared a mark and when on a second unmark", async () => {
    expect((await post("SELLER_A", "A1")).status).toBe(201);
    expect((await unmark("SELLER_A", "A1")).status).toBe(200);

    // A later unmark by someone else must not rewrite the first clear.
    clock = new Date(NOW.getTime() + 3_600_000);
    expect((await unmark("MANAGER", "A1")).status).toBe(200);

    const rows = await connected().churnContact.findMany({
      select: { clearedAt: true, clearedBy: true },
    });
    expect(rows).toEqual([{ clearedAt: NOW, clearedBy: userIds.SELLER_A }]);
  });
});

describe("contact unmark refused (T19)", () => {
  beforeEach(async () => {
    await addCustomer("A1");
    await addCustomer("B1", { sellerCode: "Carla Menezes" });
    await addTitle("A1", "2026-09-20");
    await addTitle("B1", "2026-09-20");
    expect((await post("SELLER_B", "B1")).status).toBe(201);
  });

  const problemOf = (body: Record<string, unknown>) => ({
    ...body,
    instance: undefined,
    requestId: undefined,
  });

  it("answers another portfolio like the mark does, and keeps the mark", async () => {
    const foreign = await unmark("SELLER_A", "B1");
    const unknown = await unmark("SELLER_A", "NOPE");
    const foreignMark = await post("SELLER_A", "B1");

    expect(foreign.status).toBe(404);
    expect(foreign.body).toMatchObject({ detail: "Customer was not found." });
    expect(problemOf(unknown.body as Record<string, unknown>)).toEqual(
      problemOf(foreign.body as Record<string, unknown>),
    );
    expect(problemOf(foreignMark.body as Record<string, unknown>)).toEqual(
      problemOf(foreign.body as Record<string, unknown>),
    );
    expect(await contactOf("SELLER_B", "B1")).toBe(NOW.toISOString());
  });

  it.each([
    ["SELLER_NONE", "B1"],
    ["MANAGER", "NOPE"],
  ])("answers 404 to %s unmarking %s", async (user, code) => {
    const response = await unmark(user, code);

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ detail: "Customer was not found." });
    expect(await contactOf("SELLER_B", "B1")).toBe(NOW.toISOString());
  });

  it("answers 400 to a 65-character code", async () => {
    const response = await unmark("MANAGER", "C".repeat(65));

    expect(response.status).toBe(400);
  });

  it("checks the portfolio at the time of the unmark", async () => {
    await connected().customer.update({
      where: { erpCode: "B1" },
      data: { sellerCode: "Juliana Freitas" },
    });

    const response = await unmark("SELLER_B", "B1");

    expect(response.status).toBe(404);
    expect(await contactOf("SELLER_A", "B1")).toBe(NOW.toISOString());
  });

  it.each(["FINANCE", "ADMIN"])(
    "answers 403 to %s and keeps the mark",
    async (user) => {
      const response = await unmark(user, "B1");

      expect(response.status).toBe(403);
      expect(await contactOf("SELLER_B", "B1")).toBe(NOW.toISOString());
    },
  );

  it("answers 401 without a session and keeps the mark", async () => {
    const response = await request(app).delete("/api/v1/churn-risk/B1/contact");

    expect(response.status).toBe(401);
    expect(await contactOf("SELLER_B", "B1")).toBe(NOW.toISOString());
  });
});
