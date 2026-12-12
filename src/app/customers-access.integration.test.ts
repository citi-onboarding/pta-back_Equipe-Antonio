import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";

import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import {
  customerRecordResponseSchema,
  customerSearchResponseSchema,
} from "../modules/customers/customers.schemas.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import type {
  CustomerStatus,
  OrderStatus,
  Role,
} from "../shared/database/generated/enums.js";
import * as logging from "../shared/logging/logger.js";
import { todayInRecife } from "../shared/time/business-date.js";
import { createApp } from "./create-app.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let app: ReturnType<typeof createApp>;

function db(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

function environmentFor(url: string, logLevel = "silent") {
  return parseEnvironment({
    NODE_ENV: "test",
    DATABASE_URL: url,
    LOG_LEVEL: logLevel,
  });
}

interface Session {
  id: string;
  token: string;
}

const sessions = {} as Record<
  | "juliana"
  | "manager"
  | "finance"
  | "admin"
  | "noCode"
  | "lowerCase"
  | "trailing",
  Session
>;

let sequence = 0;

async function createSession(
  role: Role,
  options: { sellerCode?: string | null; expiresInMs?: number } = {},
): Promise<Session> {
  sequence += 1;
  const user = await db().user.create({
    data: {
      email: `${role.toLowerCase()}-${String(sequence)}@example.com`,
      passwordHash: "not-used-by-these-tests",
      role,
      sellerCode: options.sellerCode ?? null,
    },
  });
  const token = randomBytes(32).toString("base64url");
  await db().session.create({
    data: {
      userId: user.id,
      expiresAt: new Date(Date.now() + (options.expiresInMs ?? 3_600_000)),
      tokenDigest: createHash("sha256").update(token).digest("hex"),
    },
  });
  return { id: user.id, token };
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  sessions.juliana = await createSession("SELLER", {
    sellerCode: "Juliana Freitas",
  });
  sessions.manager = await createSession("MANAGER");
  sessions.finance = await createSession("FINANCE");
  sessions.admin = await createSession("ADMIN");
  sessions.noCode = await createSession("SELLER");
  sessions.lowerCase = await createSession("SELLER", {
    sellerCode: "juliana freitas",
  });
  sessions.trailing = await createSession("SELLER", {
    sellerCode: "Juliana Freitas ",
  });
  app = createApp({ database, environment: environmentFor(postgres.url) });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  await db().order.deleteMany();
  await db().historyOrder.deleteMany();
  await db().historyReceivable.deleteMany();
  await db().customerSellerChange.deleteMany();
  await db().receivable.deleteMany();
  await db().customer.deleteMany();
});

async function insertCustomer(
  overrides: {
    erpCode?: string;
    companyName?: string;
    cnpj?: string;
    sellerCode?: string;
    status?: CustomerStatus;
    segment?: string;
    creditLimitCents?: number;
  } = {},
) {
  sequence += 1;
  return db().customer.create({
    data: {
      erpCode: `K${String(sequence).padStart(5, "0")}`,
      companyName: "Construtora Maracatu",
      cnpj: "12.345.678/0001-90",
      city: "Recife",
      state: "PE",
      segment: "Construtoras",
      creditLimitCents: 5_000_000,
      sellerCode: "Juliana Freitas",
      registeredOn: new Date("2026-10-01T00:00:00Z"),
      status: "ATIVO",
      erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      ...overrides,
    },
  });
}

async function insertReceivable(
  customerCode: string,
  overrides: {
    amountCents?: number;
    issuedOn?: string;
    dueOn?: string;
    paidOn?: string | null;
    status?: "PAGO" | "EM_ABERTO" | "VENCIDO";
  } = {},
) {
  sequence += 1;
  const {
    issuedOn = "2026-10-05",
    dueOn = dayOffset(-12),
    paidOn = null,
    ...rest
  } = overrides;
  return db().receivable.create({
    data: {
      erpNumber: 10_000 + sequence,
      customerCode,
      erpOrderNumber: 1,
      installment: "1/1",
      amountCents: 600_000,
      issuedOn: new Date(`${issuedOn}T00:00:00Z`),
      dueOn: new Date(`${dueOn}T00:00:00Z`),
      paidOn: paidOn === null ? null : new Date(`${paidOn}T00:00:00Z`),
      status: "EM_ABERTO",
      erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      ...rest,
    },
  });
}

function insertOrder(
  customerCode: string,
  status: OrderStatus,
  createdAt: string,
  seller = sessions.juliana,
  sellerCode = "Juliana Freitas",
) {
  return db().order.create({
    data: {
      customerCode,
      status,
      createdAt: new Date(createdAt),
      createdByUserId: seller.id,
      sellerCode,
    },
  });
}

function insertHistoryReceivable(customerCode: string, issuedOn: string) {
  sequence += 1;
  return db().historyReceivable.create({
    data: {
      number: 20_000 + sequence,
      customerCode,
      orderNumber: "HISTORICAL-ORDER",
      installment: "1/1",
      amountCents: 600_000,
      issuedOn: new Date(`${issuedOn}T00:00:00Z`),
      dueOn: new Date(`${dayOffset(-1)}T00:00:00Z`),
      status: "VENCIDO",
      sourceFile: "receivables.xlsx",
      sourceLine: sequence,
      payloadDigest: String(sequence),
    },
  });
}

function transfer(code: string, from: string, to: string, day: string) {
  return db().customerSellerChange.create({
    data: {
      customerCode: code,
      previousSellerCode: from,
      newSellerCode: to,
      erpChangedAt: new Date(`${day}T12:00:00Z`),
      detectedAt: new Date(`${day}T13:00:00Z`),
    },
  });
}

/** A calendar day relative to today in Recife, as YYYY-MM-DD. */
function dayOffset(days: number): string {
  const today = todayInRecife(new Date());
  return new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function get(token: string | undefined, url: string) {
  const call = request(app).get(url);
  return token === undefined
    ? call
    : call.set("Authorization", `Bearer ${token}`);
}

function search(token: string | undefined, text: string) {
  const call = request(app).get("/api/v1/customers").query({ search: text });
  return token === undefined
    ? call
    : call.set("Authorization", `Bearer ${token}`);
}

function record(token: string | undefined, code: string) {
  return get(token, `/api/v1/customers/${encodeURIComponent(code)}`);
}

function recent(token?: string) {
  return get(token, "/api/v1/customers/recent");
}

interface FoundCustomer {
  code: string;
  companyName: string;
  hasOverdue: boolean;
}

function found(response: { body: unknown }): FoundCustomer[] {
  return (response.body as { customers: FoundCustomer[] }).customers;
}

function namesFound(response: { body: unknown }): string[] {
  return found(response).map((customer) => customer.companyName);
}

describe("search", () => {
  it("shows a seller only the own portfolio and a manager every seller, with only the summary keys", async () => {
    const hers = await insertCustomer({ companyName: "Construtora Maracatu" });
    await insertCustomer({
      companyName: "Maracatu Norte Ltda",
      sellerCode: "Carla Menezes",
    });

    const asSeller = await search(sessions.juliana.token, "maracatu").expect(
      200,
    );
    const asManager = await search(sessions.manager.token, "maracatu").expect(
      200,
    );

    expect(asSeller.body).toEqual({
      customers: [
        {
          code: hers.erpCode,
          companyName: "Construtora Maracatu",
          cnpj: "12.345.678/0001-90",
          city: "Recife",
          state: "PE",
          seller: "Juliana Freitas",
          status: "ATIVO",
          hasOverdue: false,
        },
      ],
    });
    expect(namesFound(asManager)).toEqual([
      "Construtora Maracatu",
      "Maracatu Norte Ltda",
    ]);
    expect(customerSearchResponseSchema.safeParse(asSeller.body).success).toBe(
      true,
    );
  });

  describe("matching", () => {
    beforeEach(async () => {
      await insertCustomer({
        erpCode: "C0100",
        companyName: "Elétrica São João",
        cnpj: "12.345.678/0001-90",
      });
      await insertCustomer({
        erpCode: "C0101",
        companyName: "Cabos Ltda",
        cnpj: "98765432000110",
      });
      await insertCustomer({
        erpCode: "C0007",
        companyName: "Fios do Norte",
        cnpj: "11.111.111/0001-11",
      });
      await insertCustomer({
        erpCode: "C0102",
        companyName: "Eletrica Norte",
        cnpj: "22.222.222/0001-22",
      });
      await insertCustomer({
        erpCode: "C0103",
        companyName: "Construção Ltda",
        cnpj: "33.333.333/0001-33",
      });
    });

    it.each([
      { text: "eletrica sao", expected: ["Elétrica São João"] },
      { text: "ELÉTRICA", expected: ["Eletrica Norte", "Elétrica São João"] },
      { text: "c0007", expected: ["Fios do Norte"] },
      { text: "12345678000190", expected: ["Elétrica São João"] },
      { text: "12.345.678/0001-90", expected: ["Elétrica São João"] },
      { text: "345.678", expected: ["Elétrica São João"] },
      { text: "98.765.432/0001-10", expected: ["Cabos Ltda"] },
      { text: "construcao", expected: ["Construção Ltda"] },
      { text: "CONSTRUÇÃO", expected: ["Construção Ltda"] },
      { text: "Elétrica 345", expected: [] },
      { text: "C0007 12345678", expected: [] },
    ])("finds $expected for $text", async ({ text, expected }) => {
      const response = await search(sessions.manager.token, text).expect(200);

      expect(namesFound(response)).toEqual(expected);
    });

    it.each(["%%", "__", "m_racatu", "--", "' OR 1=1 --"])(
      "treats %s as plain text and never returns every customer",
      async (text) => {
        const response = await search(sessions.manager.token, text).expect(200);

        expect(found(response)).toEqual([]);
      },
    );

    it("matches a short numeric text only where the name, the code or the CNPJ contain it", async () => {
      await insertCustomer({ erpCode: "C0245", companyName: "Zeta 245" });
      await insertCustomer({
        erpCode: "C0300",
        companyName: "Alfa",
        cnpj: "14.500.000/0001-00",
      });

      const response = await search(sessions.manager.token, "45").expect(200);

      expect(namesFound(response)).toEqual([
        "Alfa",
        "Elétrica São João",
        "Zeta 245",
      ]);
    });
  });

  it("does not let a customer code be drowned by CNPJ matches", async () => {
    for (let index = 1; index <= 25; index += 1) {
      const label = String(index).padStart(2, "0");
      await insertCustomer({
        erpCode: `K${label}`,
        companyName: `Alfa ${label}`,
        cnpj: `10.000.000/0001-${String(index + 10)}`,
      });
    }
    await insertCustomer({
      erpCode: "C0001",
      companyName: "Zeta Comercial",
      cnpj: "99.999.999/0002-99",
    });

    const byCode = await search(sessions.manager.token, "C0001").expect(200);
    const byDigits = await search(sessions.manager.token, "0001").expect(200);

    expect(namesFound(byCode)).toEqual(["Zeta Comercial"]);
    expect(found(byDigits)).toHaveLength(20);
  });

  it("caps the result at 20 in company-name order ignoring accents and case", async () => {
    for (let index = 1; index <= 24; index += 1) {
      await insertCustomer({
        erpCode: `CAP-${String(index).padStart(2, "0")}`,
        companyName: `Comercial ${String(index).padStart(2, "0")}`,
      });
    }
    await insertCustomer({
      erpCode: "CAP-ALAMO",
      companyName: "Álamo Comercial",
    });
    for (const code of ["CAP-01", "CAP-19", "CAP-20"]) {
      await insertReceivable(code, { dueOn: dayOffset(-1) });
    }

    const response = await search(sessions.manager.token, "comercial").expect(
      200,
    );

    const names = namesFound(response);
    expect(names).toHaveLength(20);
    expect(names[0]).toBe("Álamo Comercial");
    expect(names[1]).toBe("Comercial 01");
    expect(names[19]).toBe("Comercial 19");
    expect(
      found(response).map(({ code, hasOverdue }) => ({ code, hasOverdue })),
    ).toEqual([
      { code: "CAP-ALAMO", hasOverdue: false },
      ...Array.from({ length: 19 }, (_, index) => ({
        code: `CAP-${String(index + 1).padStart(2, "0")}`,
        hasOverdue: index === 0 || index === 18,
      })),
    ]);
  });

  it("breaks a tie between equal company names by customer code", async () => {
    await insertCustomer({ erpCode: "B2", companyName: "Gemea Comercial" });
    await insertCustomer({ erpCode: "B1", companyName: "Gemea Comercial" });

    const response = await search(sessions.manager.token, "gemea").expect(200);

    expect(found(response).map((customer) => customer.code)).toEqual([
      "B1",
      "B2",
    ]);
  });

  describe("input validation through the real app", () => {
    it.each([
      { name: "missing", url: "/api/v1/customers" },
      { name: "empty", url: "/api/v1/customers?search=" },
      { name: "one character", url: "/api/v1/customers?search=a" },
      {
        name: "one character with spaces",
        url: "/api/v1/customers?search=%20a%20",
      },
      { name: "one wildcard character", url: "/api/v1/customers?search=%25" },
      { name: "one underscore", url: "/api/v1/customers?search=_" },
      {
        name: "101 characters",
        url: `/api/v1/customers?search=${"x".repeat(101)}`,
      },
      { name: "sent twice", url: "/api/v1/customers?search=ab&search=cd" },
    ])("answers 400 problem+json when the text is $name", async ({ url }) => {
      const response = await get(sessions.manager.token, url);

      expect(response.status).toBe(400);
      expect(response.type).toBe("application/problem+json");
    });

    it.each([
      { name: "2 characters", text: "ab" },
      { name: "100 characters", text: "x".repeat(100) },
      { name: "2 characters with spaces", text: " ab " },
    ])("answers 200 for a text of $name", async ({ text }) => {
      await search(sessions.manager.token, text).expect(200);
    });
  });
});

describe("recent customers", () => {
  const juliana = "Juliana Freitas";
  const patricia = "Patrícia";

  it("returns the five latest customers across portal orders and billed titles", async () => {
    const dates = [
      "2026-11-11",
      "2026-11-14",
      "2026-11-12",
      "2026-11-16",
      "2026-11-13",
      "2026-11-17",
      "2026-11-15",
    ];
    for (const [index, issuedOn] of dates.entries()) {
      const customerCode = `RECENT-${String(index)}`;
      await insertCustomer({ erpCode: customerCode });
      await insertReceivable(customerCode, { issuedOn });
    }
    await insertOrder("RECENT-0", "SENT", "2026-11-19T14:00:00Z");
    await insertOrder("RECENT-2", "SENT", "2026-11-18T14:00:00Z");
    await insertOrder("RECENT-6", "SENT", "2026-11-10T14:00:00Z");

    const response = await recent(sessions.juliana.token).expect(200);
    expect(Object.keys(response.body as object)).toEqual(["customers"]);
    expect(found(response).map(({ code }) => code)).toEqual([
      "RECENT-0",
      "RECENT-2",
      "RECENT-5",
      "RECENT-3",
      "RECENT-6",
    ]);
    for (const customer of found(response)) {
      expect(Object.keys(customer).sort()).toEqual(
        [
          "code",
          "companyName",
          "cnpj",
          "city",
          "state",
          "seller",
          "status",
          "hasOverdue",
        ].sort(),
      );
      expect(customer.hasOverdue).toBe(true);
    }

    const other = await createSession("SELLER", { sellerCode: patricia });
    await insertCustomer({ erpCode: "LEGACY", sellerCode: patricia });
    await insertCustomer({ erpCode: "ERP", sellerCode: patricia });
    await insertHistoryReceivable("LEGACY", "2026-09-30");
    await insertReceivable("ERP", { issuedOn: "2026-10-01" });
    expect(
      found(await recent(other.token).expect(200)).map(({ code }) => code),
    ).toEqual(["ERP", "LEGACY"]);
  });

  it("lists across portfolios for managers and finance and enforces session and role", async () => {
    await insertCustomer({ erpCode: "JULIANA" });
    await insertCustomer({ erpCode: "PATRICIA", sellerCode: patricia });
    await insertReceivable("JULIANA", { issuedOn: "2026-11-12" });
    await insertReceivable("PATRICIA", { issuedOn: "2026-11-13" });

    for (const { token } of [sessions.manager, sessions.finance]) {
      expect(
        found(await recent(token).expect(200)).map(({ code }) => code),
      ).toEqual(["PATRICIA", "JULIANA"]);
    }
    await recent(sessions.admin.token)
      .expect(403)
      .expect("Content-Type", /application\/problem\+json/);
    const expired = await createSession("MANAGER", { expiresInMs: -1 });
    for (const token of [undefined, "invalid-token", expired.token]) {
      await recent(token)
        .expect(401)
        .expect("Content-Type", /application\/problem\+json/);
    }
  });

  it("excludes a transferred customer from the former seller's recent list and withholds its credit flag in search", async () => {
    const other = await createSession("SELLER", { sellerCode: patricia });
    const code = "SURUBIM";
    await insertCustomer({
      erpCode: code,
      companyName: "Comercial Surubim",
      sellerCode: patricia,
    });
    await insertCustomer({ erpCode: "JULIANA" });
    await insertReceivable("JULIANA");
    await transfer(code, juliana, patricia, "2026-11-20");
    await insertReceivable(code, {
      issuedOn: "2026-11-19",
      dueOn: dayOffset(-1),
    });
    await insertReceivable(code, {
      issuedOn: "2026-11-22",
      dueOn: dayOffset(-1),
    });
    await insertOrder(code, "SENT", "2026-11-23T10:00:00Z", other, patricia);

    expect(
      found(await recent(sessions.juliana.token).expect(200)).map(
        ({ code }) => code,
      ),
    ).toEqual(["JULIANA"]);
    expect(found(await recent(other.token).expect(200))).toMatchObject([
      { code, hasOverdue: true },
    ]);
    expect(
      found(await search(sessions.juliana.token, "Surubim").expect(200)),
    ).toMatchObject([{ code, hasOverdue: false }]);
    for (const { token } of [other, sessions.manager, sessions.finance]) {
      expect(found(await search(token, "Surubim").expect(200))).toMatchObject([
        { code, hasOverdue: true },
      ]);
    }
  });

  it("uses exact current seller codes, ignores query overrides and reflects changes on the next request", async () => {
    const other = await createSession("SELLER", { sellerCode: patricia });
    await insertCustomer({ erpCode: "JULIANA" });
    await insertCustomer({ erpCode: "PATRICIA", sellerCode: patricia });
    await insertReceivable("JULIANA", { issuedOn: "2026-11-13" });
    await insertReceivable("PATRICIA", { issuedOn: "2026-11-12" });

    const own = await recent(sessions.juliana.token)
      .query({ seller: patricia })
      .expect(200);
    expect(found(own).map(({ code }) => code)).toEqual(["JULIANA"]);
    expect(
      found(await recent(other.token).expect(200)).map(({ code }) => code),
    ).toEqual(["PATRICIA"]);
    for (const { token } of [
      sessions.lowerCase,
      sessions.trailing,
      sessions.noCode,
    ]) {
      expect((await recent(token).expect(200)).body).toEqual({ customers: [] });
    }

    await db().customer.update({
      where: { erpCode: "JULIANA" },
      data: { sellerCode: patricia },
    });
    await transfer("JULIANA", juliana, patricia, "2026-11-20");
    expect((await recent(sessions.juliana.token).expect(200)).body).toEqual({
      customers: [],
    });
    expect(
      found(await recent(other.token).expect(200)).map(({ code }) => code),
    ).toEqual(["JULIANA", "PATRICIA"]);
    await db().user.update({
      where: { id: other.id },
      data: { sellerCode: juliana },
    });
    expect((await recent(other.token).expect(200)).body).toEqual({
      customers: [],
    });
  });

  it("excludes draft orders, sheet orders and customers without activity", async () => {
    await insertCustomer({ erpCode: "NO-ACTIVITY" });
    await insertCustomer({ erpCode: "DRAFT-ONLY" });
    await insertCustomer({ erpCode: "SHEET-ORDER" });
    await insertOrder("DRAFT-ONLY", "DRAFT", "2026-11-20T12:00:00Z");
    await db().historyOrder.create({
      data: {
        orderNumber: "LEGACY-ORDER",
        customerCode: "SHEET-ORDER",
        orderedOn: new Date("2026-09-30T00:00:00Z"),
        sellerCode: juliana,
        cancelled: false,
        payloadDigest: "legacy-order",
      },
    });

    expect((await recent(sessions.juliana.token).expect(200)).body).toEqual({
      customers: [],
    });
    await insertCustomer({ erpCode: "REJECTED-ONLY" });
    await insertOrder("REJECTED-ONLY", "REJECTED", "2026-11-19T12:00:00Z");
    expect(
      found(await recent(sessions.juliana.token).expect(200)).map(
        ({ code }) => code,
      ),
    ).toEqual(["REJECTED-ONLY"]);
  });

  const nonDraftStatuses = [
    "SENDING",
    "SENT",
    "SEND_ERROR",
    "CREDIT_BLOCKED",
    "AWAITING_FINANCE",
    "APPROVED",
    "REJECTED",
  ] as const satisfies readonly OrderStatus[];
  it.each(nonDraftStatuses)(
    "counts a portal order in status %s",
    async (status) => {
      await insertCustomer({ erpCode: "ONLY-ORDER" });
      await insertOrder("ONLY-ORDER", status, "2026-11-20T12:00:00Z");
      expect(
        found(await recent(sessions.juliana.token).expect(200)).map(
          ({ code }) => code,
        ),
      ).toEqual(["ONLY-ORDER"]);
    },
  );

  it("ranks by the Recife day and breaks ties by customer code", async () => {
    for (const code of ["A-TITLE", "B-ORDER", "ERP-BEFORE-CUTOFF"]) {
      await insertCustomer({ erpCode: code });
    }
    await insertReceivable("A-TITLE", { issuedOn: "2026-11-19" });
    await insertOrder("B-ORDER", "SENT", "2026-11-20T02:00:00Z");
    await insertReceivable("ERP-BEFORE-CUTOFF", { issuedOn: "2026-09-30" });
    expect(
      found(await recent(sessions.juliana.token).expect(200)).map(
        ({ code }) => code,
      ),
    ).toEqual(["A-TITLE", "B-ORDER"]);

    await insertOrder("B-ORDER", "SENT", "2026-11-20T03:00:00Z");
    expect(
      found(await recent(sessions.juliana.token).expect(200)).map(
        ({ code }) => code,
      ),
    ).toEqual(["B-ORDER", "A-TITLE"]);
  });

  it("ignores spreadsheet titles on or after the billing cutoff", async () => {
    const code = "AFTER-CUTOFF";
    await insertCustomer({ erpCode: code });

    // Relax the test database constraint to exercise the cutoff in the query.
    await db().$executeRaw`
      ALTER TABLE history_receivables DROP CONSTRAINT history_receivables_cutoff_check
    `;
    try {
      await insertHistoryReceivable(code, "2026-10-01");
      expect((await recent(sessions.juliana.token).expect(200)).body).toEqual({
        customers: [],
      });
    } finally {
      await db().historyReceivable.deleteMany({
        where: { customerCode: code },
      });
      await db().$executeRaw`
        ALTER TABLE history_receivables
          ADD CONSTRAINT history_receivables_cutoff_check
          CHECK (issued_on < DATE '2026-10-01')
      `;
    }
  });

  it("uses unpaid ERP due dates for the flag in both lists and agrees with the record", async () => {
    const cases = [
      { code: "DUE-YESTERDAY", hasOverdue: true },
      { code: "DUE-TODAY", hasOverdue: false },
      { code: "PAID", hasOverdue: false },
      { code: "STALE-PAID-STATUS", hasOverdue: true },
      { code: "SHEET-ONLY", hasOverdue: false },
    ];
    for (const { code } of cases) {
      await insertCustomer({ erpCode: code });
    }
    await insertReceivable("DUE-YESTERDAY", { dueOn: dayOffset(-1) });
    await insertReceivable("DUE-TODAY", { dueOn: dayOffset(0) });
    await insertReceivable("PAID", {
      dueOn: dayOffset(-1),
      paidOn: dayOffset(0),
      status: "VENCIDO",
    });
    await insertReceivable("STALE-PAID-STATUS", {
      dueOn: dayOffset(-1),
      status: "PAGO",
    });
    await insertHistoryReceivable("SHEET-ONLY", "2026-09-30");

    const { token } = sessions.manager;
    const searched = found(await search(token, "Maracatu").expect(200));
    const listed = found(await recent(token).expect(200));
    expect(searched).toHaveLength(cases.length);
    expect(listed).toHaveLength(cases.length);
    for (const { code, hasOverdue } of cases) {
      expect(
        searched.find((customer) => customer.code === code)?.hasOverdue,
      ).toBe(hasOverdue);
      expect(
        listed.find((customer) => customer.code === code)?.hasOverdue,
      ).toBe(hasOverdue);
      const response = await record(token, code).expect(200);
      const customer = customerRecordResponseSchema.parse(response.body);
      expect((customer.overdueReceivables?.length ?? 0) > 0).toBe(hasOverdue);
    }
  });
});

describe("record", () => {
  it("shows the credit figures and the overdue receivable of the seller's own customer", async () => {
    const customer = await insertCustomer({
      erpCode: "C0001",
      creditLimitCents: 5_000_000,
      segment: "Construtoras",
    });
    const first = await insertReceivable(customer.erpCode, {
      amountCents: 1_200_000,
      dueOn: dayOffset(10),
    });
    const second = await insertReceivable(customer.erpCode, {
      amountCents: 600_000,
      dueOn: dayOffset(20),
    });
    const overdue = await insertReceivable(customer.erpCode, {
      amountCents: 600_000,
      dueOn: dayOffset(-12),
    });

    const response = await record(sessions.juliana.token, "C0001").expect(200);

    expect(response.body).toEqual({
      code: "C0001",
      companyName: "Construtora Maracatu",
      cnpj: "12.345.678/0001-90",
      city: "Recife",
      state: "PE",
      segment: "Construtoras",
      seller: "Juliana Freitas",
      status: "ATIVO",
      access: "FULL",
      titles: [overdue, second, first].map((title) => ({
        number: title.erpNumber,
        amountCents: title.amountCents,
        issuedOn: "2026-10-05",
        dueOn: title.dueOn.toISOString().slice(0, 10),
        paidOn: null,
      })),
      creditLimitCents: 5_000_000,
      openCents: 1_800_000,
      overdueCents: 600_000,
      availableCents: 2_600_000,
      overdueReceivables: [
        {
          number: overdue.erpNumber,
          amountCents: 600_000,
          dueOn: dayOffset(-12),
          daysOverdue: 12,
        },
      ],
      newOrder: { allowed: false, reasons: ["OVERDUE_RECEIVABLES"] },
      asOf: todayInRecife(new Date()),
      dataAsOf: null,
    });
    expect(customerRecordResponseSchema.safeParse(response.body).success).toBe(
      true,
    );
  });

  it("decides overdue by the paid date and the due date, never by the stored ERP status", async () => {
    const customer = await insertCustomer({
      erpCode: "C0001",
      creditLimitCents: 10_000,
    });
    await insertReceivable(customer.erpCode, {
      amountCents: 100,
      status: "VENCIDO",
      dueOn: dayOffset(-30),
      paidOn: dayOffset(-20),
    });
    await insertReceivable(customer.erpCode, {
      amountCents: 200,
      status: "EM_ABERTO",
      dueOn: dayOffset(-30),
    });
    await insertReceivable(customer.erpCode, {
      amountCents: 400,
      status: "PAGO",
      dueOn: dayOffset(30),
    });

    const response = await record(sessions.manager.token, "C0001").expect(200);

    expect(response.body).toMatchObject({
      openCents: 400,
      overdueCents: 200,
      availableCents: 9_400,
    });
    expect(
      (response.body as { overdueReceivables: unknown[] }).overdueReceivables,
    ).toHaveLength(1);
  });

  it("counts nothing for a customer without receivables and ignores other customers' receivables", async () => {
    const clean = await insertCustomer({
      erpCode: "C0001",
      creditLimitCents: 777,
    });
    const other = await insertCustomer({ erpCode: "C0002" });
    await insertReceivable(other.erpCode);

    const response = await record(sessions.manager.token, clean.erpCode).expect(
      200,
    );

    expect(response.body).toMatchObject({
      openCents: 0,
      overdueCents: 0,
      availableCents: 777,
      overdueReceivables: [],
      newOrder: { allowed: true, reasons: [] },
    });
  });

  it("orders several overdue receivables by due date and sums them", async () => {
    const customer = await insertCustomer({ erpCode: "C0001" });
    await insertReceivable(customer.erpCode, {
      amountCents: 3,
      dueOn: dayOffset(-5),
    });
    await insertReceivable(customer.erpCode, {
      amountCents: 1,
      dueOn: dayOffset(-40),
    });
    await insertReceivable(customer.erpCode, {
      amountCents: 2,
      dueOn: dayOffset(-10),
    });

    const response = await record(sessions.manager.token, "C0001").expect(200);

    const body = response.body as {
      overdueCents: number;
      overdueReceivables: { dueOn: string; daysOverdue: number }[];
    };
    expect(body.overdueCents).toBe(6);
    expect(body.overdueReceivables.map((item) => item.dueOn)).toEqual([
      dayOffset(-40),
      dayOffset(-10),
      dayOffset(-5),
    ]);
    expect(body.overdueReceivables.map((item) => item.daysOverdue)).toEqual([
      40, 10, 5,
    ]);
  });

  it.each([
    {
      name: "blocked without receivables",
      status: "BLOQUEADO" as const,
      overdue: false,
      expected: { allowed: false, reasons: ["CUSTOMER_BLOCKED"] },
    },
    {
      name: "inactive without receivables",
      status: "INATIVO" as const,
      overdue: false,
      expected: { allowed: false, reasons: ["CUSTOMER_INACTIVE"] },
    },
    {
      name: "blocked with an overdue receivable",
      status: "BLOQUEADO" as const,
      overdue: true,
      expected: {
        allowed: false,
        reasons: ["OVERDUE_RECEIVABLES", "CUSTOMER_BLOCKED"],
      },
    },
    {
      name: "active without receivables",
      status: "ATIVO" as const,
      overdue: false,
      expected: { allowed: true, reasons: [] },
    },
  ])(
    "gives the new-order decision for a customer $name",
    async ({ status, overdue, expected }) => {
      const customer = await insertCustomer({ erpCode: "C0001", status });
      if (overdue) await insertReceivable(customer.erpCode);

      const response = await record(sessions.manager.token, "C0001").expect(
        200,
      );

      expect(response.body).toMatchObject({ status, newOrder: expected });
    },
  );

  it("answers 400 for a code of 65 characters, 404 for a missing code and 404 for a code in another case", async () => {
    await insertCustomer({ erpCode: "C0001" });

    const tooLong = await record(sessions.manager.token, "x".repeat(65));
    const missing = await record(sessions.manager.token, "NOPE");
    const lowerCase = await record(sessions.manager.token, "c0001");

    expect(tooLong.status).toBe(400);
    expect(tooLong.type).toBe("application/problem+json");
    expect(missing.status).toBe(404);
    expect(missing.type).toBe("application/problem+json");
    expect(lowerCase.status).toBe(404);
  });
});

describe("access", () => {
  it.each([
    { name: "no token", token: undefined },
    { name: "an invalid token", token: randomBytes(32).toString("base64url") },
  ])(
    "answers 401 problem+json to both routes with $name",
    async ({ token }) => {
      for (const response of [
        await search(token, "maracatu"),
        await record(token, "C0001"),
      ]) {
        expect(response.status).toBe(401);
        expect(response.type).toBe("application/problem+json");
      }
    },
  );

  it("answers 401 to both routes with an expired session", async () => {
    const expired = await createSession("MANAGER", { expiresInMs: -60_000 });

    for (const response of [
      await search(expired.token, "maracatu"),
      await record(expired.token, "C0001"),
    ]) {
      expect(response.status).toBe(401);
      expect(response.type).toBe("application/problem+json");
    }
  });

  it("answers 403 problem+json to an administrator on both routes", async () => {
    await insertCustomer({ erpCode: "C0001" });

    for (const response of [
      await search(sessions.admin.token, "maracatu"),
      await record(sessions.admin.token, "C0001"),
    ]) {
      expect(response.status).toBe(403);
      expect(response.type).toBe("application/problem+json");
    }
  });

  it("lets a manager and finance see the customers of every seller", async () => {
    await insertCustomer({ erpCode: "C0001", sellerCode: "Juliana Freitas" });
    await insertCustomer({ erpCode: "C0002", sellerCode: "Carla Menezes" });

    for (const session of [sessions.manager, sessions.finance]) {
      const listed = await search(session.token, "maracatu").expect(200);
      expect(found(listed)).toHaveLength(2);
      await record(session.token, "C0001").expect(200);
      await record(session.token, "C0002").expect(200);
    }
  });

  it("hides another seller's customer from the search and answers 404 on the record without customer data", async () => {
    const foreign = await insertCustomer({
      erpCode: "C0200",
      companyName: "Maracatu Norte Ltda",
      cnpj: "98.765.432/0001-10",
      sellerCode: "Carla Menezes",
      creditLimitCents: 4_242_424,
    });
    await insertReceivable(foreign.erpCode, { amountCents: 987_654 });

    for (const text of [
      "Maracatu Norte",
      "98.765.432/0001-10",
      "98765432000110",
      "C0200",
    ]) {
      const response = await search(sessions.juliana.token, text).expect(200);
      expect(found(response)).toEqual([]);
    }
    const forbidden = await record(sessions.juliana.token, "C0200");

    expect(forbidden.status).toBe(404);
    expect(forbidden.type).toBe("application/problem+json");
    const text = JSON.stringify(forbidden.body);
    for (const secret of [
      "Maracatu",
      "98.765.432",
      "98765432",
      "4242424",
      "987654",
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("gives a seller without a seller code an empty search and 403 on every record", async () => {
    await insertCustomer({ erpCode: "C0001" });

    const listed = await search(sessions.noCode.token, "maracatu").expect(200);

    expect(found(listed)).toEqual([]);
    for (const response of [
      await record(sessions.noCode.token, "C0001"),
      await record(sessions.noCode.token, "NOPE"),
    ]) {
      expect(response.status).toBe(403);
      expect(response.type).toBe("application/problem+json");
    }
  });

  it.each(["lowerCase", "trailing"] as const)(
    "finds nothing and answers 404 for a seller code that differs only by %s",
    async (who) => {
      await insertCustomer({ erpCode: "C0001", sellerCode: "Juliana Freitas" });

      const listed = await search(sessions[who].token, "maracatu").expect(200);

      expect(found(listed)).toEqual([]);
      const forbidden = await record(sessions[who].token, "C0001");
      expect(forbidden.status).toBe(404);
      expect(forbidden.type).toBe("application/problem+json");
    },
  );

  it("applies a reassignment and a change of the seller's own code on the next request", async () => {
    const seller = await createSession("SELLER", {
      sellerCode: "Juliana Freitas",
    });
    await insertCustomer({ erpCode: "C0001", sellerCode: "Juliana Freitas" });

    expect(found(await search(seller.token, "maracatu"))).toHaveLength(1);
    await record(seller.token, "C0001").expect(200);

    await db().customer.update({
      where: { erpCode: "C0001" },
      data: { sellerCode: "Carla Menezes" },
    });

    expect(found(await search(seller.token, "maracatu"))).toEqual([]);
    expect((await record(seller.token, "C0001")).status).toBe(404);

    await db().user.update({
      where: { id: seller.id },
      data: { sellerCode: "Carla Menezes" },
    });

    expect(found(await search(seller.token, "maracatu"))).toHaveLength(1);
    await record(seller.token, "C0001").expect(200);
  });
});

describe("historical customer access", () => {
  const juliana = "Juliana Freitas";
  const patricia = "Patrícia";
  const carla = "Carla Menezes";
  const noCredit = {
    creditLimitCents: null,
    openCents: null,
    overdueCents: null,
    availableCents: null,
    overdueReceivables: null,
    newOrder: null,
  };

  async function title(
    code: string,
    issuedOn: string,
    paidOn: string | null = null,
  ) {
    const dueOn = "2026-10-25";
    const amountCents = 75_000;
    const row = await insertReceivable(code, {
      issuedOn,
      dueOn,
      paidOn,
      amountCents,
    });
    return { number: row.erpNumber, amountCents, issuedOn, dueOn, paidOn };
  }

  it("lists Surubim in the same session after a recorded transfer and shows only the former seller's titles", async () => {
    const code = "SURUBIM";
    await insertCustomer({
      erpCode: code,
      companyName: "Comercial Surubim",
      sellerCode: patricia,
    });
    const october = await title(code, "2026-10-12", "2026-10-24");
    const november = await title(code, "2026-11-01");
    const last = await title(code, "2026-11-19");
    const lastHigherNumber = await title(code, "2026-11-19");
    await title(code, "2026-11-20");
    await title(code, "2026-11-21");

    const { token } = sessions.juliana;
    expect(found(await search(token, "Surubim").expect(200))).toEqual([]);
    await record(token, code).expect(404);

    await transfer(code, juliana, patricia, "2026-11-20");

    expect(found(await search(token, "Surubim").expect(200))).toEqual([
      {
        code,
        companyName: "Comercial Surubim",
        cnpj: "12.345.678/0001-90",
        city: "Recife",
        state: "PE",
        seller: patricia,
        status: "ATIVO",
        hasOverdue: false,
      },
    ]);
    const response = await record(token, code).expect(200);
    expect(response.body).toEqual({
      code,
      companyName: "Comercial Surubim",
      cnpj: "12.345.678/0001-90",
      city: "Recife",
      state: "PE",
      segment: "Construtoras",
      seller: patricia,
      status: "ATIVO",
      asOf: todayInRecife(new Date()),
      dataAsOf: null,
      access: "FORMER_SELLER",
      titles: [lastHigherNumber, last, november, october],
      ...noCredit,
    });
  });

  it("keeps exact former seller codes and rejects unrelated or unauthorized requests", async () => {
    const code = "SURUBIM";
    await insertCustomer({
      erpCode: code,
      companyName: "Comercial Surubim",
      sellerCode: patricia,
    });
    await insertCustomer({
      erpCode: "NEVER-HELD",
      companyName: "Surubim Norte",
      sellerCode: carla,
    });
    await transfer(code, juliana, patricia, "2026-11-20");

    for (const { token, status } of [
      { token: sessions.lowerCase.token, status: 404 },
      { token: sessions.trailing.token, status: 404 },
      // A seller without a seller code has no portfolio at all: still 403.
      { token: sessions.noCode.token, status: 403 },
    ]) {
      expect(found(await search(token, "Surubim").expect(200))).toEqual([]);
      await record(token, code).expect(status);
    }
    const denied = await record(sessions.juliana.token, "NEVER-HELD").expect(
      404,
    );
    expect(JSON.stringify(denied.body)).not.toMatch(
      /Surubim Norte|12\.345\.678|creditLimitCents/,
    );
    await record(sessions.juliana.token, "UNKNOWN").expect(404);
    await record(sessions.admin.token, code).expect(403);
    await search(sessions.admin.token, "Surubim").expect(403);
    await record(undefined, code).expect(401);
    await search(undefined, "Surubim").expect(401);
    expect(
      found(await search(sessions.juliana.token, "Surubim").expect(200)).map(
        ({ code }) => code,
      ),
    ).toEqual(["SURUBIM"]);
  });

  it("shows all titles and existing credit figures to the current seller, manager and finance", async () => {
    const code = "SURUBIM";
    await insertCustomer({ erpCode: code, sellerCode: patricia });
    await transfer(code, juliana, patricia, "2026-11-20");
    const paid = await title(code, "2026-11-19", "2026-11-29");
    const unpaid = await title(code, "2026-11-21");
    const current = await createSession("SELLER", { sellerCode: patricia });
    for (const { token } of [current, sessions.manager, sessions.finance]) {
      const response = await record(token, code).expect(200);
      expect(response.body).toMatchObject({
        access: "FULL",
        titles: [unpaid, paid],
        creditLimitCents: 5_000_000,
        openCents: 0,
        overdueCents: 75_000,
        availableCents: 4_925_000,
        overdueReceivables: [{ number: unpaid.number, amountCents: 75_000 }],
        newOrder: { allowed: false, reasons: ["OVERDUE_RECEIVABLES"] },
      });
    }
  });

  it("applies the current portfolio when there are no recorded transfers", async () => {
    const code = "SURUBIM";
    await insertCustomer({ erpCode: code, companyName: "Comercial Surubim" });
    const current = await title(code, "2026-11-21");
    expect(
      found(await search(sessions.juliana.token, "Surubim").expect(200)),
    ).toHaveLength(1);
    const response = await record(sessions.juliana.token, code).expect(200);
    expect(response.body).toMatchObject({
      access: "FULL",
      titles: [current],
      creditLimitCents: 5_000_000,
    });
  });

  it.each([
    { first: juliana, second: patricia },
    { first: patricia, second: juliana },
  ])(
    "shows the served titles after a transfer from $first to $second",
    async ({ first, second }) => {
      const code = "TRANSFER";
      await insertCustomer({ erpCode: code, sellerCode: second });
      await transfer(code, first, second, "2026-11-20");
      const earlier = await title(code, "2026-11-19");
      const later = await title(code, "2026-11-20");
      const patriciaSession = await createSession("SELLER", {
        sellerCode: patricia,
      });
      const sellerSession = (seller: string) =>
        seller === juliana ? sessions.juliana : patriciaSession;
      const former = await record(sellerSession(first).token, code).expect(200);
      const current = await record(sellerSession(second).token, code).expect(
        200,
      );
      expect(former.body).toMatchObject({
        access: "FORMER_SELLER",
        titles: [earlier],
        ...noCredit,
      });
      expect(current.body).toMatchObject({
        access: "FULL",
        titles: [later, earlier],
      });
    },
  );

  it.each([juliana, carla])(
    "isolates both former assignments when %s holds the final portfolio",
    async (currentSeller) => {
      const code = "MULTIPLE";
      await insertCustomer({ erpCode: code, sellerCode: currentSeller });
      await transfer(code, juliana, patricia, "2026-11-10");
      await transfer(code, patricia, currentSeller, "2026-11-20");
      const first = await title(code, "2026-11-09");
      const middle = await title(code, "2026-11-10");
      const last = await title(code, "2026-11-20");
      const patriciaSession = await createSession("SELLER", {
        sellerCode: patricia,
      });
      const former = await record(patriciaSession.token, code).expect(200);
      expect(former.body).toMatchObject({
        access: "FORMER_SELLER",
        titles: [middle],
      });

      const firstSeller = await record(sessions.juliana.token, code).expect(
        200,
      );
      if (currentSeller === juliana) {
        expect(firstSeller.body).toMatchObject({
          access: "FULL",
          titles: [last, middle, first],
        });
      } else {
        expect(firstSeller.body).toMatchObject({
          access: "FORMER_SELLER",
          titles: [first],
        });
        const carlaSession = await createSession("SELLER", {
          sellerCode: carla,
        });
        const current = await record(carlaSession.token, code).expect(200);
        expect(current.body).toMatchObject({
          access: "FULL",
          titles: [last, middle, first],
        });
      }
    },
  );

  it("keeps one customer record snapshot when a former seller regains the customer mid-request", async () => {
    const code = "SNAPSHOT";
    await insertCustomer({ erpCode: code, sellerCode: patricia });
    await transfer(code, juliana, patricia, "2026-11-20");
    const earlier = await title(code, "2026-11-19");
    const later = await title(code, "2026-11-21");
    let transferred = false;
    const instrumented = db().$extends({
      query: {
        async $queryRaw({ args, query }) {
          const rows = await query(args);
          if (!transferred && args.sql.includes('END AS "creditLimitCents"')) {
            transferred = true;
            await db().$transaction([
              db().customerSellerChange.create({
                data: {
                  customerCode: code,
                  previousSellerCode: patricia,
                  newSellerCode: juliana,
                  erpChangedAt: new Date("2026-11-22T12:00:00Z"),
                  detectedAt: new Date("2026-11-22T13:00:00Z"),
                },
              }),
              db().customer.update({
                where: { erpCode: code },
                data: { sellerCode: juliana },
              }),
            ]);
          }
          return rows;
        },
      },
    });
    const target = createApp({
      database: instrumented as unknown as Database,
      environment: environmentFor(postgres?.url ?? ""),
    });

    const before = await request(target)
      .get(`/api/v1/customers/${code}`)
      .set("Authorization", `Bearer ${sessions.juliana.token}`)
      .expect(200);
    expect(transferred).toBe(true);
    expect(before.body).toMatchObject({
      access: "FORMER_SELLER",
      titles: [earlier],
      ...noCredit,
    });

    const after = await record(sessions.juliana.token, code).expect(200);
    expect(after.body).toMatchObject({
      access: "FULL",
      titles: [later, earlier],
    });
  });

  it("opens an empty historical record for a former seller with no titles in the served period", async () => {
    const code = "EMPTY";
    await insertCustomer({ erpCode: code, sellerCode: patricia });
    await transfer(code, juliana, patricia, "2026-11-20");
    await title(code, "2026-11-20");
    const response = await record(sessions.juliana.token, code).expect(200);
    expect(response.body).toMatchObject({
      access: "FORMER_SELLER",
      titles: [],
      ...noCredit,
    });
  });
});

describe("stored data only", () => {
  it("answers the search, recent list and record without any outgoing network call", async () => {
    await insertCustomer({ erpCode: "C0001" });
    await insertReceivable("C0001");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("The ERP must not be called.");
    });
    try {
      await search(sessions.manager.token, "maracatu").expect(200);
      await record(sessions.manager.token, "C0001").expect(200);
      const response = await recent(sessions.manager.token).expect(200);
      expect(found(response)).toMatchObject([
        { code: "C0001", hasOverdue: true },
      ]);

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("imports nothing from the ERP client, another module or the app layer", () => {
    const directory = fileURLToPath(
      new URL("../modules/customers/", import.meta.url),
    );
    const sources = readdirSync(directory).filter(
      (name) => name.endsWith(".ts") && !name.includes(".test."),
    );

    expect(sources.length).toBeGreaterThan(0);
    for (const name of sources) {
      const imports = [
        ...readFileSync(`${directory}${name}`, "utf8").matchAll(
          /from\s+"([^"]+)"/g,
        ),
      ].map((match) => match[1] ?? "");
      for (const specifier of imports) {
        expect(specifier, `${name} imports ${specifier}`).not.toMatch(
          /shared\/erp\/|\.\.\/auth\/|\.\.\/erp-sync\/|\.\.\/\.\.\/app\//,
        );
      }
    }
  });
});

describe("logs and failures", () => {
  function captureLogs() {
    let output = "";
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        output += String(chunk);
        callback();
      },
    });
    const logger = logging.createLogger({ LOG_LEVEL: "info" }, destination);
    const factory = vi.spyOn(logging, "createLogger").mockReturnValue(logger);
    return {
      output: () => output,
      stop: () => {
        factory.mockRestore();
      },
    };
  }

  function appLoggingInfo(database: Database) {
    return createApp({
      database,
      environment: environmentFor(postgres?.url ?? "", "info"),
    });
  }

  function managerAuth() {
    return { Authorization: `Bearer ${sessions.manager.token}` };
  }

  function failingDatabase(real: Database, message: string): Database {
    const fail = () => Promise.reject(new Error(message));
    return real.$extends({
      query: { customer: { findMany: fail, findFirst: fail } },
    }) as unknown as Database;
  }

  it.each([
    {
      name: "recent activity",
      path: "/api/v1/customers/recent",
      queryPattern: /\bFROM\s+orders\b/i,
    },
    {
      name: "search due dates",
      path: "/api/v1/customers?search=Maracatu",
      queryPattern: /\bpaid_on\s+IS\s+NULL\b/i,
    },
  ])(
    "redacts a failure during the $name query",
    async ({ path, queryPattern }) => {
      await insertCustomer({ erpCode: "C0001" });
      await insertReceivable("C0001");
      let failedRead = false;
      const failing = db().$extends({
        query: {
          async $queryRaw({ args, query }) {
            if (queryPattern.test(args.sql)) {
              failedRead = true;
              throw new Error(
                "read failed for Construtora Maracatu 12.345.678/0001-90",
              );
            }
            return query(args);
          },
        },
      }) as unknown as Database;
      const logs = captureLogs();
      try {
        const response = await request(appLoggingInfo(failing))
          .get(path)
          .set(managerAuth())
          .expect(500)
          .expect("Content-Type", /application\/problem\+json/);
        expect(failedRead).toBe(true);
        expect(response.body).toMatchObject({
          detail: "An unexpected error occurred.",
        });
        expect(JSON.stringify(response.body)).not.toMatch(
          /stack|read failed|maracatu|12\.345\.678/i,
        );
        expect(logs.output()).not.toMatch(/read failed|maracatu|12\.345\.678/i);
      } finally {
        logs.stop();
      }
    },
  );

  it("redacts a storage failure during the customer title query", async () => {
    const code = "C0001";
    await insertCustomer({ erpCode: code });
    await insertReceivable(code);
    const logs = captureLogs();
    const failing = db().$extends({
      query: {
        async $queryRaw({ args, query }) {
          if (/\bFROM\s+receivables\b/i.test(args.sql)) {
            throw new Error(
              "title read failed for Construtora Maracatu 12.345.678/0001-90",
            );
          }
          return query(args);
        },
      },
    }) as unknown as Database;
    try {
      const response = await request(appLoggingInfo(failing))
        .get(`/api/v1/customers/${code}`)
        .set(managerAuth())
        .expect(500);
      expect(response.type).toBe("application/problem+json");
      expect(response.body).toMatchObject({
        detail: "An unexpected error occurred.",
      });
      for (const text of [JSON.stringify(response.body), logs.output()]) {
        expect(text).not.toMatch(/title read failed|maracatu|12\.345\.678/i);
      }
    } finally {
      logs.stop();
    }
  });

  it("writes no search text, CNPJ or company name to the log on success", async () => {
    await insertCustomer({ erpCode: "C0001" });
    const logs = captureLogs();
    try {
      const logged = appLoggingInfo(db());
      const auth = managerAuth();
      await request(logged)
        .get("/api/v1/customers")
        .query({ search: "Construtora Maracatu" })
        .set(auth)
        .expect(200);
      await request(logged)
        .get("/api/v1/customers")
        .query({ search: "12.345.678/0001-90" })
        .set(auth)
        .expect(200);
      await request(logged)
        .get("/api/v1/customers/C0001")
        .set(auth)
        .expect(200);

      const output = logs.output().toLowerCase();
      expect(output).toContain("/api/v1/customers");
      expect(output).not.toContain("maracatu");
      expect(output).not.toContain("12.345.678");
      expect(output).not.toContain("12345678");
    } finally {
      logs.stop();
    }
  });

  it("answers 500 with a generic detail and logs no search text, CNPJ or company name when the database fails", async () => {
    await insertCustomer({ erpCode: "C0001" });
    const logs = captureLogs();
    try {
      const failing = appLoggingInfo(
        failingDatabase(
          db(),
          "relation failed for Construtora Maracatu 12.345.678/0001-90",
        ),
      );
      const auth = managerAuth();

      const searched = await request(failing)
        .get("/api/v1/customers")
        .query({ search: "Construtora Maracatu" })
        .set(auth);
      const opened = await request(failing)
        .get("/api/v1/customers/C0001")
        .set(auth);

      for (const response of [searched, opened]) {
        expect(response.status).toBe(500);
        expect(response.type).toBe("application/problem+json");
        expect((response.body as { detail: string }).detail).toBe(
          "An unexpected error occurred.",
        );
        const body = JSON.stringify(response.body);
        expect(body).not.toContain("relation failed");
        expect(body).not.toContain("12.345.678");
        expect(body).not.toContain("stack");
      }
      const output = logs.output().toLowerCase();
      expect(output).not.toContain("maracatu");
      expect(output).not.toContain("12.345.678");
      expect(output).not.toContain("12345678");
    } finally {
      logs.stop();
    }
  });
});

describe("historical access guards", () => {
  const former = "Juliana Freitas";
  const current = "Patrícia";
  const transferred = "SURUBIM";
  const unrelated = "NEVER-HELD";

  beforeEach(async () => {
    await insertCustomer({ erpCode: transferred, sellerCode: current });
    await insertCustomer({ erpCode: unrelated, sellerCode: current });
    await db().customerSellerChange.create({
      data: {
        customerCode: transferred,
        previousSellerCode: former,
        newSellerCode: current,
        erpChangedAt: new Date("2026-11-20T12:00:00Z"),
        detectedAt: new Date("2026-11-20T13:00:00Z"),
      },
    });
  });

  it("keeps overdue customers in the current portfolio after a transfer", async () => {
    const owned = "CURRENT";
    await insertCustomer({ erpCode: owned, sellerCode: former });
    await insertReceivable(owned);
    const hidden = await insertReceivable(transferred);

    const path = "/api/v1/sales-dashboard/overdue-customers";
    const staff = await get(sessions.manager.token, path).expect(200);
    expect(staff.body).toMatchObject({
      customers: expect.arrayContaining([
        expect.objectContaining({
          customerCode: transferred,
          receivables: [expect.objectContaining({ number: hidden.erpNumber })],
        }),
      ]),
    });
    const seller = await get(sessions.juliana.token, path).expect(200);
    expect(seller.body).toMatchObject({
      customers: [{ customerCode: owned, overdueCents: 600_000 }],
    });
    expect((seller.body as { customers: unknown[] }).customers).toHaveLength(1);
  });

  it("refuses a draft order for a transferred customer like any foreign customer", async () => {
    await record(sessions.juliana.token, transferred).expect(200);
    const createDraft = (customerCode: string) =>
      request(app)
        .post("/api/v1/orders")
        .set("Authorization", `Bearer ${sessions.juliana.token}`)
        .send({ customerCode })
        // ADR-0036: outside the current portfolio looks like an unknown code.
        .expect(404);
    const historical = await createDraft(transferred);
    const foreign = await createDraft(unrelated);

    expect(historical.type).toBe("application/problem+json");
    expect(historical.body).toEqual({
      ...(foreign.body as Record<string, unknown>),
      requestId: expect.any(String),
    });
    expect(
      await db().order.count({
        where: { customerCode: { in: [transferred, unrelated] } },
      }),
    ).toBe(0);
  });
});

describe("historical access response time", () => {
  it("ranks billed spreadsheet history and portal orders within the portfolio in under 2 seconds", async () => {
    const owned = ["V-ORDER", "V-HISTORY", "V-OLDER", "V-A", "V-B", "V-C"];
    const foreign = Array.from(
      { length: 144 },
      (_, index) => `V-FOREIGN-${String(index)}`,
    );
    for (const code of [...owned, ...foreign]) {
      await insertCustomer({
        erpCode: code,
        companyName: `${code} Volume Synthetic`,
        sellerCode: owned.includes(code) ? "Juliana Freitas" : "Carla Menezes",
      });
    }
    const other = await createSession("SELLER", {
      sellerCode: "Carla Menezes",
    });
    await db().order.createMany({
      data: foreign.flatMap((customerCode) =>
        Array.from({ length: 30 }, () => ({
          customerCode,
          status: "SENT",
          createdAt: new Date("2026-11-19T14:00:00Z"),
          createdByUserId: other.id,
          sellerCode: "Carla Menezes",
        })),
      ),
    });
    await insertOrder("V-ORDER", "SENT", "2026-10-02T14:00:00Z");
    await insertOrder("V-OLDER", "SENT", "2026-09-29T14:00:00Z");
    await insertHistoryReceivable("V-HISTORY", "2026-09-30");
    for (const code of ["V-B", "V-A", "V-C"])
      await insertHistoryReceivable(code, "2026-09-28");

    const listed = await search(
      sessions.juliana.token,
      "Volume Synthetic",
    ).expect(200);
    expect(found(listed).map(({ code }) => code)).toEqual([...owned].sort());

    const start = performance.now();
    const response = await recent(sessions.juliana.token).expect(200);
    const elapsed = performance.now() - start;
    console.info(`S3-40 seller recent customers: ${elapsed.toFixed(1)} ms`);
    expect(found(response).map(({ code }) => code)).toEqual([
      "V-ORDER",
      "V-HISTORY",
      "V-OLDER",
      "V-A",
      "V-B",
    ]);
    expect(elapsed, "seller recent customers response time").toBeLessThan(
      2_000,
    );
  });

  it("answers search, recent customers, historical record and weekly revenue in under 2 seconds with a seeded portfolio", async () => {
    const customerCodes = Array.from(
      { length: 150 },
      (_, index) => `P${String(index).padStart(4, "0")}`,
    );
    const transferredCodes = customerCodes.slice(0, 50);
    const issueDays = ["2026-11-09", "2026-11-15", "2026-11-16", "2026-11-22"];

    await db().customer.createMany({
      data: customerCodes.map((erpCode, index) => ({
        erpCode,
        companyName: `Cliente ${String(index).padStart(3, "0")} Maracatu`,
        cnpj: `10.000.${String(index).padStart(3, "0")}/0001-00`,
        city: "Recife",
        state: "PE",
        segment: "Construtoras",
        creditLimitCents: 5_000_000,
        sellerCode:
          index >= transferredCodes.length && index % 2 === 0
            ? "Juliana Freitas"
            : "Carla Menezes",
        registeredOn: new Date("2026-10-01T00:00:00Z"),
        status: "ATIVO" as const,
        erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      })),
    });
    await db().customerSellerChange.createMany({
      data: transferredCodes.map((customerCode) => ({
        customerCode,
        previousSellerCode: "Juliana Freitas",
        newSellerCode: "Carla Menezes",
        erpChangedAt: new Date("2026-11-20T12:00:00Z"),
        detectedAt: new Date("2026-11-20T13:00:00Z"),
      })),
    });
    await db().receivable.createMany({
      data: issueDays.flatMap((issuedOn, weekDayIndex) =>
        customerCodes.map((customerCode, customerIndex) => {
          const index = weekDayIndex * customerCodes.length + customerIndex;
          return {
            erpNumber: 50_000 + index,
            customerCode,
            erpOrderNumber: 1,
            installment: "1/1",
            amountCents: 100_000,
            issuedOn: new Date(`${issuedOn}T00:00:00Z`),
            dueOn: new Date(`${dayOffset((index % 40) - 20)}T00:00:00Z`),
            status: "EM_ABERTO" as const,
            erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
          };
        }),
      ),
    });
    const searchStart = performance.now();
    const listed = await search(sessions.juliana.token, "maracatu").expect(200);
    const searchMs = performance.now() - searchStart;

    const recordStart = performance.now();
    const historical = await record(sessions.juliana.token, "P0000").expect(
      200,
    );
    const recordMs = performance.now() - recordStart;

    const revenueStart = performance.now();
    const revenue = await get(
      sessions.manager.token,
      "/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-11-16",
    ).expect(200);
    const revenueMs = performance.now() - revenueStart;

    expect(found(listed)[0]).toMatchObject({
      code: "P0000",
      seller: "Carla Menezes",
    });
    expect(historical.body).toMatchObject({
      access: "FORMER_SELLER",
      titles: [
        { issuedOn: "2026-11-16" },
        { issuedOn: "2026-11-15" },
        { issuedOn: "2026-11-09" },
      ],
    });
    expect(revenue.body).toMatchObject({
      totalCents: 30_000_000,
      previousTotalCents: 30_000_000,
    });
    expect(searchMs, "seller search response time").toBeLessThan(2_000);
    expect(recordMs, "former-seller record response time").toBeLessThan(2_000);
    expect(revenueMs, "weekly revenue response time").toBeLessThan(2_000);
    for (const [role, { token }] of [
      ["SELLER", sessions.juliana],
      ["MANAGER", sessions.manager],
    ] as const) {
      const start = performance.now();
      const recentCustomers = await recent(token).expect(200);
      const elapsed = performance.now() - start;
      expect(found(recentCustomers)).toHaveLength(5);
      expect(elapsed, `${role} recent customers response time`).toBeLessThan(
        2_000,
      );
    }
  });
});
