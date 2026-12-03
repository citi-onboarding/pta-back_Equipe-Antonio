import { createHash, randomBytes } from "node:crypto";
import { Writable } from "node:stream";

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
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import type { Role } from "../shared/database/generated/enums.js";
import * as logging from "../shared/logging/logger.js";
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
  "patricia" | "juliana" | "manager" | "finance" | "admin",
  Session
>;

let sequence = 0;

async function createSession(
  role: Role,
  sellerCode: string | null,
): Promise<Session> {
  sequence += 1;
  const user = await db().user.create({
    data: {
      email: `${role.toLowerCase()}-${String(sequence)}@example.com`,
      passwordHash: "not-used-by-these-tests",
      role,
      sellerCode,
    },
  });
  const token = randomBytes(32).toString("base64url");
  await db().session.create({
    data: {
      userId: user.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      tokenDigest: createHash("sha256").update(token).digest("hex"),
    },
  });
  return { id: user.id, token };
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  sessions.patricia = await createSession("SELLER", "Patrícia Lins");
  sessions.juliana = await createSession("SELLER", "Juliana Freitas");
  sessions.manager = await createSession("MANAGER", null);
  sessions.finance = await createSession("FINANCE", null);
  sessions.admin = await createSession("ADMIN", null);
  app = createApp({ database, environment: environmentFor(postgres.url) });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  await db().$executeRawUnsafe(
    "TRUNCATE order_status_changes, order_items, orders, receivables, customers, products CASCADE",
  );
  await db().customer.create({
    data: {
      erpCode: "C0007",
      companyName: "Construtora Maracatu",
      cnpj: "12.345.678/0001-90",
      city: "Recife",
      state: "PE",
      segment: "Construtoras",
      creditLimitCents: 2_000_000,
      sellerCode: "Patrícia Lins",
      registeredOn: new Date("2026-10-01T00:00:00Z"),
      status: "ATIVO",
      erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
    },
  });
  for (const [code, description, price] of [
    ["P00012", "Disjuntor 20A", 1890],
    ["P00031", "Cabo Flexível", 4500],
  ] as const) {
    await db().product.create({
      data: {
        erpCode: code,
        description,
        category: "Geral",
        unit: "UN",
        listPriceCents: price,
        active: true,
        erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      },
    });
  }
});

const auth = (session: Session) => ({
  Authorization: `Bearer ${session.token}`,
});
const orderId = "22222222-2222-4222-8222-222222222222";

describe("products and orders behind the session", () => {
  it("answers 401 without a session on every route", async () => {
    const calls = [
      request(app).get("/api/v1/products").query({ search: "cabo" }),
      request(app).post("/api/v1/orders").send({ customerCode: "C0007" }),
      request(app).get("/api/v1/orders"),
      request(app).get(`/api/v1/orders/${orderId}`),
      request(app).put(`/api/v1/orders/${orderId}/items`).send({ items: [] }),
    ];

    for (const call of calls) {
      expect((await call).status).toBe(401);
    }
  });

  it("lets a seller search, create, fill and read a draft end to end", async () => {
    const found = await request(app)
      .get("/api/v1/products")
      .query({ search: "cabo" })
      .set(auth(sessions.patricia));
    expect(found.status).toBe(200);
    expect(found.body).toEqual({
      products: [
        {
          code: "P00031",
          description: "Cabo Flexível",
          unit: "UN",
          listPriceCents: 4500,
        },
      ],
    });

    const created = await request(app)
      .post("/api/v1/orders")
      .set(auth(sessions.patricia))
      .send({ customerCode: "C0007" });
    expect(created.status).toBe(201);

    const id = (created.body as { id: string }).id;
    const filled = await request(app)
      .put(`/api/v1/orders/${id}/items`)
      .set(auth(sessions.patricia))
      .send({
        items: [
          { productCode: "P00012", quantity: 40 },
          { productCode: "P00012", quantity: 10 },
          { productCode: "P00031", quantity: 3 },
        ],
      });
    expect(filled.status).toBe(200);
    expect(filled.body).toMatchObject({
      totalCents: 108_000,
      credit: { availableCents: 2_000_000, exceedsCents: 0 },
    });

    const read = await request(app)
      .get(`/api/v1/orders/${id}`)
      .set(auth(sessions.patricia));
    expect(read.status).toBe(200);
    expect(read.body).toEqual({
      ...(filled.body as object),
      history: [
        {
          fromStatus: null,
          toStatus: "DRAFT",
          changedBy: { name: "Patrícia Lins", role: "SELLER" },
          changedAt: expect.any(String),
          note: null,
        },
      ],
    });
  });

  it("applies the roles", async () => {
    const search = (session: Session) =>
      request(app)
        .get("/api/v1/products")
        .query({ search: "cabo" })
        .set(auth(session));
    expect((await search(sessions.manager)).status).toBe(200);
    expect((await search(sessions.finance)).status).toBe(200);
    expect((await search(sessions.admin)).status).toBe(403);

    for (const session of [
      sessions.manager,
      sessions.finance,
      sessions.admin,
    ]) {
      const response = await request(app)
        .post("/api/v1/orders")
        .set(auth(session))
        .send({ customerCode: "C0007" });
      expect(response.status).toBe(403);
    }
    const foreign = await request(app)
      .post("/api/v1/orders")
      .set(auth(sessions.juliana))
      .send({ customerCode: "C0007" });
    expect(foreign.status).toBe(403);
    expect(await db().order.count()).toBe(0);
  });
});

describe("the published contract", () => {
  it("documents the products and orders routes", async () => {
    const response = await request(app).get("/openapi.json");

    const document = response.body as {
      paths: Record<string, object | undefined>;
      components: { schemas: Record<string, { enum?: string[] }> };
    };
    for (const path of [
      "/api/v1/products",
      "/api/v1/orders",
      "/api/v1/orders/{id}",
      "/api/v1/orders/{id}/items",
    ]) {
      expect(Object.keys(document.paths)).toContain(path);
    }
    expect(document.components.schemas.OrderStatus?.enum).toHaveLength(8);
    expect(Object.keys(document.paths["/api/v1/orders"] ?? {})).toContain(
      "get",
    );
    expect(Object.keys(document.components.schemas)).toEqual(
      expect.arrayContaining(["Order", "OrderList", "OrderDetail"]),
    );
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

  const secret =
    "relation failed for Construtora Maracatu 12.345.678/0001-90 u@example.com";

  // Fails the list batch transaction when targeted, or calls to the named
  // models on the client and inside interactive transactions.
  function failingDatabase(real: Database, targets: string[]): Database {
    const failing = new Proxy(
      {},
      { get: () => () => Promise.reject(new Error(secret)) },
    );
    const wrap = <T extends object>(target: T): T =>
      new Proxy(target, {
        get(inner, property) {
          if (property === "$transaction") {
            type Callback = (tx: object) => unknown;
            const transaction = Reflect.get(inner, property, inner) as (
              run: Callback | readonly unknown[],
              options?: object,
            ) => unknown;
            return (run: Callback | readonly unknown[], options?: object) => {
              if (typeof run === "function") {
                return transaction.call(inner, (tx) => run(wrap(tx)), options);
              }
              if (targets.includes(property)) {
                return Promise.reject(new Error(secret));
              }
              return transaction.call(inner, run, options);
            };
          }
          if (typeof property === "string" && targets.includes(property)) {
            return failing;
          }
          const value: unknown = Reflect.get(inner, property, inner);
          return typeof value === "function"
            ? (value as (...args: unknown[]) => unknown).bind(inner)
            : value;
        },
      });
    return wrap(real);
  }

  function logged(targets: string[]) {
    return createApp({
      database: failingDatabase(db(), targets),
      environment: environmentFor(postgres?.url ?? "", "info"),
    });
  }

  it("answers 500 with a generic detail and logs no customer text when the database fails", async () => {
    const created = await request(app)
      .post("/api/v1/orders")
      .set(auth(sessions.patricia))
      .send({ customerCode: "C0007" });
    const id = (created.body as { id: string }).id;
    const logs = captureLogs();
    try {
      const calls = [
        request(logged(["product"]))
          .get("/api/v1/products")
          .query({ search: "cabo" })
          .set(auth(sessions.manager)),
        request(logged(["customer"]))
          .post("/api/v1/orders")
          .set(auth(sessions.patricia))
          .send({ customerCode: "C0007" }),
        request(logged(["order"]))
          .post("/api/v1/orders")
          .set(auth(sessions.patricia))
          .send({ customerCode: "C0007" }),
        request(logged(["order"]))
          .get(`/api/v1/orders/${id}`)
          .set(auth(sessions.patricia)),
        request(logged(["$transaction"]))
          .get("/api/v1/orders")
          .set(auth(sessions.patricia)),
        request(logged(["$transaction"]))
          .get("/api/v1/orders")
          .set(auth(sessions.manager)),
        request(logged(["order"]))
          .get(`/api/v1/orders/${id}`)
          .set(auth(sessions.finance)),
        request(logged(["product"]))
          .put(`/api/v1/orders/${id}/items`)
          .set(auth(sessions.patricia))
          .send({ items: [{ productCode: "P00012", quantity: 1 }] }),
        request(logged(["orderItem"]))
          .put(`/api/v1/orders/${id}/items`)
          .set(auth(sessions.patricia))
          .send({ items: [{ productCode: "P00012", quantity: 1 }] }),
      ];

      for (const call of calls) {
        const response = await call;
        expect(response.status).toBe(500);
        expect(response.type).toBe("application/problem+json");
        expect((response.body as { detail: string }).detail).toBe(
          "An unexpected error occurred.",
        );
        const body = JSON.stringify(response.body);
        expect(body).not.toContain("relation failed");
        expect(body).not.toContain("12.345.678");
        expect(body).not.toContain("example.com");
      }
      const output = logs.output().toLowerCase();
      expect(output).not.toContain("maracatu");
      expect(output).not.toContain("12.345.678");
      expect(output).not.toContain("relation failed");
      expect(output).not.toContain("example.com");
    } finally {
      logs.stop();
    }
  });
});
