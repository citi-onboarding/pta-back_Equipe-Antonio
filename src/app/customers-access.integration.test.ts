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
    dueOn?: string;
    paidOn?: string | null;
    status?: "PAGO" | "EM_ABERTO" | "VENCIDO";
  } = {},
) {
  sequence += 1;
  const { dueOn = dayOffset(-12), paidOn = null, ...rest } = overrides;
  return db().receivable.create({
    data: {
      erpNumber: 10_000 + sequence,
      customerCode,
      erpOrderNumber: 1,
      installment: "1/1",
      amountCents: 600_000,
      issuedOn: new Date("2026-10-05T00:00:00Z"),
      dueOn: new Date(`${dueOn}T00:00:00Z`),
      paidOn: paidOn === null ? null : new Date(`${paidOn}T00:00:00Z`),
      status: "EM_ABERTO",
      erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      ...rest,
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

interface FoundCustomer {
  code: string;
  companyName: string;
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
        companyName: `Comercial ${String(index).padStart(2, "0")}`,
      });
    }
    await insertCustomer({ companyName: "Álamo Comercial" });

    const response = await search(sessions.manager.token, "comercial").expect(
      200,
    );

    const names = namesFound(response);
    expect(names).toHaveLength(20);
    expect(names[0]).toBe("Álamo Comercial");
    expect(names[1]).toBe("Comercial 01");
    expect(names[19]).toBe("Comercial 19");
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

describe("record", () => {
  it("shows the credit figures and the overdue receivable of the seller's own customer", async () => {
    const customer = await insertCustomer({
      erpCode: "C0001",
      creditLimitCents: 5_000_000,
      segment: "Construtoras",
    });
    await insertReceivable(customer.erpCode, {
      amountCents: 1_200_000,
      dueOn: dayOffset(10),
    });
    await insertReceivable(customer.erpCode, {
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

  it("hides another seller's customer from the search and answers 403 on the record without customer data", async () => {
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

    expect(forbidden.status).toBe(403);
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
    "finds nothing and answers 403 for a seller code that differs only by %s",
    async (who) => {
      await insertCustomer({ erpCode: "C0001", sellerCode: "Juliana Freitas" });

      const listed = await search(sessions[who].token, "maracatu").expect(200);

      expect(found(listed)).toEqual([]);
      const forbidden = await record(sessions[who].token, "C0001");
      expect(forbidden.status).toBe(403);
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
    expect((await record(seller.token, "C0001")).status).toBe(403);

    await db().user.update({
      where: { id: seller.id },
      data: { sellerCode: "Carla Menezes" },
    });

    expect(found(await search(seller.token, "maracatu"))).toHaveLength(1);
    await record(seller.token, "C0001").expect(200);
  });
});

describe("stored data only", () => {
  it("answers both routes without any outgoing network call", async () => {
    await insertCustomer({ erpCode: "C0001" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("The ERP must not be called.");
    });
    try {
      await search(sessions.manager.token, "maracatu").expect(200);
      await record(sessions.manager.token, "C0001").expect(200);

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
    const failingCustomer = new Proxy(
      {},
      { get: () => () => Promise.reject(new Error(message)) },
    );
    return new Proxy(real, {
      get(target, property) {
        if (property === "customer") return failingCustomer;
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
  }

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

describe("speed", () => {
  it("answers a search and a record in under 2 seconds with 150 customers and 600 receivables", async () => {
    await db().customer.createMany({
      data: Array.from({ length: 150 }, (_, index) => ({
        erpCode: `P${String(index).padStart(4, "0")}`,
        companyName: `Cliente ${String(index).padStart(3, "0")} Maracatu`,
        cnpj: `10.000.${String(index).padStart(3, "0")}/0001-00`,
        city: "Recife",
        state: "PE",
        segment: "Construtoras",
        creditLimitCents: 5_000_000,
        sellerCode: index % 2 === 0 ? "Juliana Freitas" : "Carla Menezes",
        registeredOn: new Date("2026-10-01T00:00:00Z"),
        status: "ATIVO" as const,
        erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      })),
    });
    await db().receivable.createMany({
      data: Array.from({ length: 600 }, (_, index) => ({
        erpNumber: 50_000 + index,
        customerCode: `P${String(index % 150).padStart(4, "0")}`,
        erpOrderNumber: 1,
        installment: "1/1",
        amountCents: 100_000,
        issuedOn: new Date("2026-10-05T00:00:00Z"),
        dueOn: new Date(`${dayOffset((index % 40) - 20)}T00:00:00Z`),
        status: "EM_ABERTO" as const,
        erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      })),
    });

    const searchStart = performance.now();
    await search(sessions.manager.token, "maracatu").expect(200);
    const searchMs = performance.now() - searchStart;
    const recordStart = performance.now();
    await record(sessions.manager.token, "P0001").expect(200);
    const recordMs = performance.now() - recordStart;

    expect(searchMs).toBeLessThan(2_000);
    expect(recordMs).toBeLessThan(2_000);
  });
});
