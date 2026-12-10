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
import type { OrderStatus, Role } from "../shared/database/generated/enums.js";
import * as logging from "../shared/logging/logger.js";
import type { OrderSender } from "../modules/orders/orders.service.js";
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
  | "patricia"
  | "juliana"
  | "noCode"
  | "blankCode"
  | "manager"
  | "finance"
  | "admin",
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
  sessions.noCode = await createSession("SELLER", null);
  sessions.blankCode = await createSession("SELLER", "   ");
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

describe("order submission composition", () => {
  const syntheticKey = "synthetic-erp-key";
  const syntheticUpstreamBody = "synthetic-private-erp-response";
  const erpCustomer = {
    codigo: "C0007",
    razaoSocial: "Synthetic customer",
    cnpj: "00000000000191",
    cidade: "Recife",
    uf: "PE",
    segmento: "Commercial",
    limiteCreditoCentavos: 1_890,
    vendedor: "Patrícia Lins",
    dataCadastro: "2026-10-01",
    status: "ATIVO",
    atualizadoEm: "2026-11-29T00:00:00Z",
  };
  const paidTitle = {
    numero: 41,
    cliente: "C0007",
    pedidoErp: 20,
    parcela: "1/1",
    valorCentavos: 500,
    emissao: "2026-10-01",
    vencimento: "2026-11-20",
    pagamento: "2026-11-19",
    status: "PAGO",
    atualizadoEm: "2026-11-29T00:00:00Z",
  };
  const emptyPage = {
    dados: [],
    pagina: 1,
    tamanho: 20,
    total: 0,
    totalPaginas: 0,
  };

  interface FixtureOptions {
    logLevel?: string;
    /** `fake` injects a sender; `real` lets the application compose it. */
    sender?: "fake" | "real";
    /** `none` passes no override at all, as the server does. */
    override?: "test" | "none";
    configured?: boolean;
    /** The ERP order writes switch; `unset` leaves the variable out. */
    writes?: "on" | "off" | "unset";
    now?: () => Date;
  }

  async function fixture({
    logLevel = "silent",
    sender = "fake",
    override = "test",
    configured = true,
    writes = configured ? "on" : "unset",
    now,
  }: FixtureOptions = {}) {
    if (!postgres) throw new Error("Database was not started.");
    const seller = sessions.patricia;
    await db().order.create({
      data: {
        id: orderId,
        customerCode: "C0007",
        sellerCode: "Patrícia Lins",
        createdByUserId: seller.id,
        totalCents: 1_890,
        items: {
          create: {
            productCode: "P00012",
            quantity: 1,
            unitPriceCents: 1_890,
            needsReview: false,
          },
        },
        statusChanges: {
          create: {
            toStatus: "DRAFT",
            changedByUserId: seller.id,
            changedAt: new Date("2026-11-29T12:00:00Z"),
          },
        },
      },
    });
    const fetch = vi.fn<typeof globalThis.fetch>();
    const send = vi.fn<OrderSender["send"]>().mockResolvedValue({
      kind: "sent",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    const server = createApp({
      database: db(),
      environment: parseEnvironment({
        DATABASE_URL: postgres.url,
        NODE_ENV: "test",
        LOG_LEVEL: logLevel,
        ...(configured
          ? {
              ERP_API_URL: "https://erp.example.test",
              ERP_API_KEY: syntheticKey,
              ORDER_PRICE_QUOTE_SECRET:
                "synthetic-test-secret-for-order-quotes",
            }
          : {}),
        ...(writes === "unset" ? {} : { ERP_ORDER_WRITES: writes }),
      }),
      ...(override === "none"
        ? {}
        : {
            orderSubmission: {
              ...(sender === "fake" ? { sender: { send } } : {}),
              ...(now === undefined ? {} : { now }),
              fetch,
            },
          }),
    });
    const read = () =>
      db().order.findUniqueOrThrow({
        where: { id: orderId },
        include: { items: true, statusChanges: { orderBy: { id: "asc" } } },
      });
    const path = `/api/v1/orders/${orderId}/submit`;
    return { fetch, send, read, server, path };
  }

  it("uses the configured ERP transport and hands off an authenticated seller's order", async () => {
    const seller = sessions.patricia;
    const { fetch, send, server, path } = await fixture();
    fetch
      .mockImplementationOnce(() => Promise.resolve(Response.json(erpCustomer)))
      .mockImplementationOnce(() => Promise.resolve(Response.json(emptyPage)));

    await request(server).post(path).set(auth(seller)).expect(200, {
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    const calls = fetch.mock.calls.map((args) => new Request(...args));
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
      "/v1/clientes/C0007",
      "/v1/titulos",
    ]);
    expect(calls.map((call) => call.headers.get("X-Api-Key"))).toEqual([
      syntheticKey,
      syntheticKey,
    ]);
    expect(send).toHaveBeenCalledExactlyOnceWith(orderId, seller.id);
  });

  it.each([
    {
      name: "customer credentials rejected",
      kind: "rejected_credentials",
      read: "customer",
      response: () => new Response(syntheticUpstreamBody, { status: 401 }),
    },
    {
      name: "wrong customer identity",
      kind: "invalid_payload",
      read: "customer",
      response: () =>
        Response.json({
          ...erpCustomer,
          codigo: "C0008",
          razaoSocial: syntheticUpstreamBody,
        }),
    },
    {
      name: "customer transport timeout",
      kind: "timeout",
      read: "customer",
      response: () => {
        throw new DOMException(syntheticUpstreamBody, "TimeoutError");
      },
    },
    {
      name: "titles service unavailable",
      kind: "unavailable",
      read: "titles",
      response: () =>
        new Response(syntheticUpstreamBody, {
          status: 503,
          headers: { "Retry-After": "600" },
        }),
    },
    {
      name: "unusable titles JSON",
      kind: "invalid_payload",
      read: "titles",
      response: () => new Response(syntheticUpstreamBody),
    },
    {
      name: "wrong title identity",
      kind: "invalid_payload",
      read: "titles",
      response: () =>
        Response.json({
          ...emptyPage,
          dados: [{ ...paidTitle, cliente: "C0008" }],
          total: 1,
          totalPaginas: 1,
        }),
    },
    {
      name: "titles split over two pages",
      kind: "invalid_payload",
      read: "titles",
      response: () =>
        Response.json({
          ...emptyPage,
          dados: [paidTitle],
          total: 21,
          totalPaginas: 2,
        }),
    },
    {
      name: "truncated titles page",
      kind: "invalid_payload",
      read: "titles",
      response: () =>
        Response.json({
          ...emptyPage,
          dados: [paidTitle],
          total: 2,
          totalPaginas: 1,
        }),
    },
    {
      name: "duplicate titles on an otherwise complete page",
      kind: "invalid_payload",
      read: "titles",
      response: () =>
        Response.json({
          ...emptyPage,
          dados: [paidTitle, paidTitle],
          total: 2,
          totalPaginas: 1,
        }),
    },
  ])(
    "keeps the order and protects logs after $name",
    async ({ read: failingRead, response, kind }) => {
      let logs = "";
      const destination = new Writable({
        write(chunk, _encoding, callback) {
          logs += chunk.toString();
          callback();
        },
      });
      const logger = logging.createLogger({ LOG_LEVEL: "info" }, destination);
      const factory = vi.spyOn(logging, "createLogger").mockReturnValue(logger);
      try {
        const { fetch, send, read, server, path } = await fixture({
          logLevel: "info",
        });
        if (failingRead === "titles") {
          fetch.mockImplementationOnce(() =>
            Promise.resolve(Response.json(erpCustomer)),
          );
        }
        fetch.mockImplementationOnce(() => Promise.resolve().then(response));
        const before = await read();

        const result = await request(server)
          .post(path)
          .set(auth(sessions.patricia))
          .expect(503);
        expect(result.type).toBe("application/problem+json");
        expect(result.body).toMatchObject({ type: "about:blank", status: 503 });
        expect(result.text).not.toContain(syntheticKey);
        expect(result.text).not.toContain(syntheticUpstreamBody);
        expect(logs).toContain(path);
        expect(logs).not.toContain(syntheticKey);
        expect(logs).not.toContain(syntheticUpstreamBody);
        // 27.8: the warning names the order, the read and the failure kind,
        // never the customer.
        const warning = logs
          .split("\n")
          .find((line) => line.includes("ORDER_SUBMIT_ERP_FAILED"));
        expect(warning).toBeDefined();
        expect(JSON.parse(warning ?? "{}")).toMatchObject({
          module: "orders",
          orderId,
          read: failingRead === "customer" ? "customer" : "receivables",
          kind,
        });
        expect(logs).not.toContain("Construtora Maracatu");
        expect(logs).not.toContain(erpCustomer.razaoSocial);
        const requests = fetch.mock.calls.map((args) => new Request(...args));
        expect(requests.map((call) => new URL(call.url).pathname)).toEqual(
          failingRead === "customer"
            ? ["/v1/clientes/C0007"]
            : ["/v1/clientes/C0007", "/v1/titulos"],
        );
        expect(requests.every((call) => call.method === "GET")).toBe(true);
        expect(await read()).toEqual(before);
        expect(send).not.toHaveBeenCalled();
      } finally {
        factory.mockRestore();
      }
    },
  );

  // 27.5 (D34): a Retry-After that does not fit in 15 seconds fails at once.
  it("answers 503 at once when the ERP asks to wait longer than the deadline", async () => {
    const { fetch, send, read, server, path } = await fixture();
    fetch.mockImplementationOnce(() =>
      Promise.resolve(
        new Response(null, { status: 429, headers: { "Retry-After": "120" } }),
      ),
    );
    const before = await read();

    await request(server).post(path).set(auth(sessions.patricia)).expect(503);
    expect(fetch).toHaveBeenCalledOnce();
    expect(await read()).toEqual(before);
    expect(send).not.toHaveBeenCalled();
  }, 5_000);

  // 27.8 (D48): a customer missing in the ERP is a block, not an outage.
  it("blocks a customer missing in the ERP with a null credit and keeps DRAFT", async () => {
    const { fetch, send, read, server, path } = await fixture();
    fetch.mockImplementationOnce(() =>
      Promise.resolve(new Response(syntheticUpstreamBody, { status: 404 })),
    );
    const before = await read();

    const result = await request(server)
      .post(path)
      .set(auth(sessions.patricia))
      .expect(409);
    expect(result.body).toMatchObject({
      type: "https://node-boilerplate.dev/problems/order-submit-blocked",
      reasons: ["CUSTOMER_NOT_FOUND"],
      credit: null,
    });
    expect(result.text).not.toContain(syntheticUpstreamBody);
    expect(fetch).toHaveBeenCalledOnce();
    expect(await read()).toEqual(before);
    expect(send).not.toHaveBeenCalled();
  });

  // 27.9 (D34): 10 submissions per minute per user, before any ERP read.
  it("answers 429 to the 11th submission of a user in a minute, without ERP reads", async () => {
    const { fetch, server, path } = await fixture();
    fetch
      .mockImplementationOnce(() => Promise.resolve(Response.json(erpCustomer)))
      .mockImplementationOnce(() => Promise.resolve(Response.json(emptyPage)));

    const statuses: number[] = [];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await request(server)
        .post(path)
        .set(auth(sessions.patricia));
      statuses.push(response.status);
    }
    expect(statuses).toEqual([200, ...Array<number>(9).fill(409)]);

    const limited = await request(server)
      .post(path)
      .set(auth(sessions.patricia))
      .expect(429);
    expect(limited.type).toBe("application/problem+json");
    expect(limited.body).toMatchObject({
      status: 429,
      detail: "Muitos envios em pouco tempo. Tente de novo em 1 minuto.",
    });
    expect(fetch).toHaveBeenCalledTimes(2);

    // Another seller has a count of its own.
    await request(server).post(path).set(auth(sessions.juliana)).expect(404);
  });

  it("rejects unsupported submission media before querying the ERP", async () => {
    const { fetch, send, read, server, path } = await fixture();
    fetch
      .mockImplementationOnce(() => Promise.resolve(Response.json(erpCustomer)))
      .mockImplementationOnce(() => Promise.resolve(Response.json(emptyPage)));
    const before = await read();

    const response = await request(server)
      .post(path)
      .set(auth(sessions.patricia))
      .type("text/plain")
      .send('{"totalCents":1}');

    expect({
      status: response.status,
      type: response.type,
      erpReads: fetch.mock.calls.length,
      handoffs: send.mock.calls.length,
      order: await read(),
    }).toEqual({
      status: 415,
      type: "application/problem+json",
      erpReads: 0,
      handoffs: 0,
      order: before,
    });
  });

  const retryPath = `/api/v1/orders/${orderId}/retry`;

  /** An ERP that accepts the order, answered at `fetch`. */
  function acceptingErp(...input: Parameters<typeof globalThis.fetch>) {
    const call = new Request(...input);
    const { pathname } = new URL(call.url);
    if (pathname === "/v1/clientes/C0007") {
      return Promise.resolve(Response.json(erpCustomer));
    }
    if (pathname === "/v1/titulos") {
      return Promise.resolve(Response.json(emptyPage));
    }
    if (call.method === "POST") {
      return Promise.resolve(
        Response.json(
          {
            numero: 70_001,
            cliente: "C0007",
            itens: [
              {
                produto: "P00012",
                quantidade: 1,
                precoUnitarioCentavos: 1_890,
              },
            ],
            valorTotalCentavos: 1_890,
            referenciaPortal: orderId,
          },
          { status: 201 },
        ),
      );
    }
    return Promise.resolve(
      Response.json({
        dados: [],
        pagina: 1,
        tamanho: 50,
        total: 0,
        totalPaginas: 0,
      }),
    );
  }

  it("composes the real sender over the configured ERP", async () => {
    const { fetch, read, server, path } = await fixture({ sender: "real" });
    fetch.mockImplementation(acceptingErp);

    await request(server).post(path).set(auth(sessions.patricia)).expect(200, {
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });

    expect(await read()).toMatchObject({
      status: "SENT",
      erpOrderNumber: 70_001,
    });
    const post = fetch.mock.calls
      .map((args) => new Request(...args))
      .find((call) => call.method === "POST");
    expect(post?.url).toBe("https://erp.example.test/v1/pedidos");
    expect(post?.headers.get("Idempotency-Key")).toBe(orderId);
    expect(post?.headers.get("X-Api-Key")).toBe(syntheticKey);
  });

  it("composes it with the three variables and no override at all", async () => {
    const global = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(acceptingErp);
    try {
      const { server, path } = await fixture({ override: "none" });

      await request(server)
        .post(path)
        .set(auth(sessions.patricia))
        .expect(200, {
          status: "SENT",
          erpOrderNumber: 70_001,
          valuesChanged: false,
        });
      expect(global).toHaveBeenCalledTimes(3);
    } finally {
      global.mockRestore();
    }
  });

  // D64: the three variables alone never write to the ERP.
  it.each(["unset", "off"] as const)(
    "keeps DRAFT and calls no ERP with the three variables and the writes switch %s",
    async (writes) => {
      const global = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(acceptingErp);
      try {
        const { read, server, path } = await fixture({
          override: "none",
          writes,
        });
        const before = await read();

        await request(server)
          .post(path)
          .set(auth(sessions.patricia))
          .expect(503);
        await db().order.update({
          where: { id: orderId },
          data: {
            status: "SEND_ERROR",
            updatedAt: new Date(Date.now() - 60_000),
          },
        });
        await request(server)
          .post(retryPath)
          .set(auth(sessions.patricia))
          .expect(503);

        expect(global).not.toHaveBeenCalled();
        expect((await read()).statusChanges).toEqual(before.statusChanges);
      } finally {
        global.mockRestore();
      }
    },
  );

  // S2-06: the web shows send and retry by the server switch, not its own.
  it.each([
    { writes: "on", configured: true, enabled: true },
    { writes: "off", configured: true, enabled: false },
    { writes: "unset", configured: true, enabled: false },
    { writes: "unset", configured: false, enabled: false },
  ] as const)(
    "tells in the order detail whether submission is on (writes $writes, configured $configured)",
    async ({ writes, configured, enabled }) => {
      const global = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(acceptingErp);
      try {
        const { fetch, server } = await fixture({ writes, configured });

        fetch.mockImplementation(acceptingErp);
        for (const session of [
          sessions.patricia,
          sessions.manager,
          sessions.finance,
        ]) {
          const response = await request(server)
            .get(`/api/v1/orders/${orderId}`)
            .set(auth(session));
          expect(response.status).toBe(200);
          expect(response.body.submissionEnabled).toBe(enabled);
          expect(response.body.credit.source).toBe(enabled ? "erp" : "synced");
        }
        // One ERP read (customer and titles) serves the three readers: the
        // detail keeps a customer's live credit for a minute (RN-15).
        expect(fetch).toHaveBeenCalledTimes(enabled ? 2 : 0);
        expect(global).not.toHaveBeenCalled();
      } finally {
        global.mockRestore();
      }
    },
  );

  it("takes over a stuck delivery according to the injected clock", async () => {
    const { fetch, read, server } = await fixture({
      sender: "real",
      now: () => new Date(Date.now() + 121_000),
    });
    fetch.mockImplementation(acceptingErp);
    await db().order.update({
      where: { id: orderId },
      data: { status: "SENDING", updatedAt: new Date() },
    });

    await request(server)
      .post(retryPath)
      .set(auth(sessions.patricia))
      .expect(200, {
        status: "SENT",
        erpOrderNumber: 70_001,
        valuesChanged: false,
      });
    expect((await read()).status).toBe("SENT");
  });

  it("keeps DRAFT without the ERP configuration", async () => {
    const { fetch, read, server, path } = await fixture({
      override: "none",
      configured: false,
    });
    const before = await read();
    await request(server).post(path).set(auth(sessions.patricia)).expect(503);
    expect(await read()).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps SEND_ERROR on a retry without the ERP configuration", async () => {
    const { read, server } = await fixture({
      override: "none",
      configured: false,
    });
    await db().order.update({
      where: { id: orderId },
      data: {
        status: "SEND_ERROR",
        updatedAt: new Date(Date.now() - 60_000),
      },
    });
    const before = await read();

    await request(server)
      .post(retryPath)
      .set(auth(sessions.patricia))
      .expect(503);
    expect(await read()).toEqual(before);
  });

  it("counts submissions and retries together, before any ERP call", async () => {
    const { fetch, send, server, path } = await fixture();
    fetch
      .mockImplementationOnce(() => Promise.resolve(Response.json(erpCustomer)))
      .mockImplementationOnce(() => Promise.resolve(Response.json(emptyPage)));
    await request(server).post(path).set(auth(sessions.patricia)).expect(200);
    for (let attempt = 0; attempt < 9; attempt += 1) {
      await request(server)
        .post(retryPath)
        .set(auth(sessions.patricia))
        .expect(409);
    }

    await request(server)
      .post(retryPath)
      .set(auth(sessions.patricia))
      .expect(429);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledOnce();
  });

  it("logs a failed delivery without the key, the address or an ERP body", async () => {
    let logs = "";
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        logs += String(chunk);
        callback();
      },
    });
    const logger = logging.createLogger({ LOG_LEVEL: "info" }, destination);
    const factory = vi.spyOn(logging, "createLogger").mockReturnValue(logger);
    try {
      const { fetch, server, path } = await fixture({
        logLevel: "info",
        sender: "real",
      });
      fetch.mockImplementation((...input) => {
        const call = new Request(...input);
        const delivery = new URL(call.url).pathname === "/v1/pedidos";
        if (!delivery) return acceptingErp(...input);
        return Promise.resolve(
          new Response(syntheticUpstreamBody, {
            status: call.method === "POST" ? 503 : 500,
          }),
        );
      });

      const result = await request(server)
        .post(path)
        .set(auth(sessions.patricia))
        .expect(503);

      expect(result.body).toMatchObject({
        type: "https://node-boilerplate.dev/problems/order-send-failed",
      });
      const warning = logs
        .split("\n")
        .find((line) => line.includes("ORDER_SEND_ERP_FAILED"));
      expect(JSON.parse(warning ?? "{}")).toMatchObject({
        module: "orders",
        orderId,
        kind: "uncertain",
        status: 503,
      });
      for (const text of [logs, result.text]) {
        expect(text).not.toContain(syntheticKey);
        expect(text).not.toContain(syntheticUpstreamBody);
        expect(text).not.toContain("erp.example.test");
      }
    } finally {
      factory.mockRestore();
    }
  });

  it.each([
    { name: "invalid UUID", status: 400 },
    { name: "non-boolean confirmation", status: 400 },
    { name: "client money fields", status: 400 },
    { name: "no session", status: 401 },
    { name: "manager", status: 403 },
    { name: "finance", status: 403 },
    { name: "admin", status: 403 },
    { name: "another seller", status: 404 },
    { name: "seller without code", status: 403 },
    // 27.15 item 11: a code made only of spaces is no code.
    { name: "seller with a blank code", status: 403 },
    { name: "lost local portfolio", status: 403 },
    { name: "unknown order", status: 404 },
    { name: "empty draft", status: 422 },
    { name: "deactivated product", status: 422 },
  ])(
    "rejects $name at the real route before ERP reads",
    async ({ name, status }) => {
      const { fetch, send, read, server, path } = await fixture();
      let target = path;
      let session: Session | undefined = sessions.patricia;
      let body: object | undefined;

      switch (name) {
        case "invalid UUID":
          target = "/api/v1/orders/not-a-uuid/submit";
          break;
        case "non-boolean confirmation":
          body = { confirmPrices: "true" };
          break;
        case "client money fields":
          body = {
            confirmPrices: false,
            unitPriceCents: 1,
            totalCents: 1,
            discount: 1,
          };
          break;
        case "no session":
          session = undefined;
          break;
        case "manager":
        case "finance":
        case "admin":
          session = sessions[name];
          break;
        case "another seller":
          session = sessions.juliana;
          break;
        case "seller without code":
          session = sessions.noCode;
          break;
        case "seller with a blank code":
          session = sessions.blankCode;
          break;
        case "lost local portfolio":
          await db().customer.update({
            where: { erpCode: "C0007" },
            data: { sellerCode: "Juliana Freitas" },
          });
          break;
        case "unknown order":
          target = "/api/v1/orders/99999999-9999-4999-8999-999999999999/submit";
          break;
        case "empty draft":
          await db().orderItem.deleteMany({ where: { orderId } });
          break;
        case "deactivated product":
          await db().product.update({
            where: { erpCode: "P00012" },
            data: { active: false },
          });
          break;
      }
      const before = await read();
      const call = request(server).post(target);
      if (session) call.set(auth(session));
      if (body) call.send(body);
      const result = await call.expect(status);
      expect(result.type).toBe("application/problem+json");
      expect(await read()).toEqual(before);
      expect(fetch).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("rejects an ERP portfolio reassignment after local authorization", async () => {
    const { fetch, read, send, server, path } = await fixture();
    fetch.mockImplementationOnce(() =>
      Promise.resolve(
        Response.json({ ...erpCustomer, vendedor: "Juliana Freitas" }),
      ),
    );
    const before = await read();
    await request(server).post(path).set(auth(sessions.patricia)).expect(403);
    expect(fetch).toHaveBeenCalledOnce();
    expect(await read()).toEqual(before);
    expect(send).not.toHaveBeenCalled();
  });

  it("exposes the authenticated price preview to an allowed browser origin", async () => {
    const { fetch, read, send, server, path } = await fixture();
    fetch
      .mockImplementationOnce(() => Promise.resolve(Response.json(erpCustomer)))
      .mockImplementationOnce(() => Promise.resolve(Response.json(emptyPage)));
    await db().product.update({
      where: { erpCode: "P00012" },
      data: { listPriceCents: 1_940 },
    });
    const before = await read();
    const response = await request(server)
      .post(path)
      .set(auth(sessions.patricia))
      .set("Origin", "http://localhost:5173")
      .expect(409)
      .expect("Access-Control-Expose-Headers", /\border-price-quote\b/i);
    expect(response.get("Order-Price-Quote")).toEqual(expect.any(String));
    expect(response.body).toMatchObject({
      type: "https://node-boilerplate.dev/problems/order-prices-changed",
      items: [
        {
          productCode: "P00012",
          oldUnitPriceCents: 1_890,
          newUnitPriceCents: 1_940,
        },
      ],
      newTotalCents: 1_940,
    });
    expect(await read()).toEqual(before);
    expect(send).not.toHaveBeenCalled();
  });
});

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
      credit: { availableCents: 2_000_000, exceedsCents: 0, source: "synced" },
      canReturnToDraft: false,
      isOwner: true,
      submissionEnabled: false,
      erpOrderNumber: null,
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
    // ADR-0036: another portfolio is answered like an unknown code.
    expect(foreign.status).toBe(404);
    expect(await db().order.count()).toBe(0);
  });
});

describe("finance queue", () => {
  const url = "/api/v1/finance-queue";
  const queuedAt = new Date("2026-12-01T14:00:00.000Z");
  const idOf = (digit: number) =>
    `${String(digit).repeat(8)}-0000-4000-8000-000000000000`;

  interface OrderFixture {
    status: OrderStatus;
    totalCents: number;
    id?: string;
    customerCode?: string;
    erpOrderNumber?: number;
    /** Entries into AWAITING_FINANCE, oldest first. */
    forwards?: { at: Date; justification: string }[];
  }

  async function insertOrder({
    forwards = [],
    customerCode = "C0007",
    ...order
  }: OrderFixture) {
    const created = await db().order.create({
      data: {
        ...order,
        customerCode,
        sellerCode: "Patrícia Lins",
        createdByUserId: sessions.patricia.id,
        statusChanges: {
          create: forwards.map(({ at, justification }) => ({
            fromStatus: "CREDIT_BLOCKED" as const,
            toStatus: "AWAITING_FINANCE" as const,
            changedByUserId: sessions.patricia.id,
            changedAt: at,
            note: justification,
          })),
        },
      },
    });
    return created.id;
  }

  const waiting = (
    totalCents: number,
    at = queuedAt,
    more: Partial<OrderFixture> = {},
  ) =>
    insertOrder({
      status: "AWAITING_FINANCE",
      totalCents,
      forwards: [{ at, justification: "Paga os títulos na sexta" }],
      ...more,
    });

  async function insertTitle(
    erpNumber: number,
    amountCents: number,
    {
      customerCode = "C0007",
      erpOrderNumber = 1,
      issuedOn = "2026-10-01",
      dueOn = "2026-12-20",
      paidOn,
    }: {
      customerCode?: string;
      erpOrderNumber?: number;
      issuedOn?: string;
      dueOn?: string;
      paidOn?: string;
    } = {},
  ) {
    await db().receivable.create({
      data: {
        erpNumber,
        customerCode,
        erpOrderNumber,
        installment: "1/1",
        amountCents,
        issuedOn: new Date(`${issuedOn}T00:00:00Z`),
        dueOn: new Date(`${dueOn}T00:00:00Z`),
        paidOn: paidOn === undefined ? null : new Date(`${paidOn}T00:00:00Z`),
        status: paidOn === undefined ? "EM_ABERTO" : "PAGO",
        erpUpdatedAt: queuedAt,
      },
    });
  }

  const setLimit = (erpCode: string, creditLimitCents: number) =>
    db().customer.update({ where: { erpCode }, data: { creditLimitCents } });

  async function secondCustomer(creditLimitCents: number) {
    await db().customer.create({
      data: {
        erpCode: "C0008",
        companyName: "Elétrica Suape",
        cnpj: "98.765.432/0001-10",
        city: "Ipojuca",
        state: "PE",
        segment: "Revendas",
        creditLimitCents,
        sellerCode: "Patrícia Lins",
        registeredOn: new Date("2026-10-01T00:00:00Z"),
        status: "ATIVO",
        erpUpdatedAt: queuedAt,
      },
    });
  }

  const queue = async (server = app) =>
    request(server).get(url).set(auth(sessions.finance));

  it("shows how much a waiting order exceeds the limit, without the ERP", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    if (!postgres) throw new Error("Database was not started.");
    const server = createApp({
      database: db(),
      environment: parseEnvironment({
        DATABASE_URL: postgres.url,
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        ERP_API_URL: "https://erp.example.test",
        ERP_API_KEY: "synthetic-erp-key",
        ORDER_PRICE_QUOTE_SECRET: "synthetic-test-secret-for-order-quotes",
        ERP_ORDER_WRITES: "on",
      }),
      orderSubmission: { fetch },
    });
    await setLimit("C0007", 3_500_000);
    await secondCustomer(9_000_000);
    await insertTitle(1, 400_000);
    await insertTitle(2, 200_000, { dueOn: "2026-11-01" });
    await insertTitle(3, 999_999, {
      erpOrderNumber: 70_010,
      paidOn: "2026-11-20",
    });
    // In transit without a title: counted.
    await insertOrder({ status: "SEND_ERROR", totalCents: 400_000 });
    // In transit that already has a title: not counted twice.
    await insertOrder({
      status: "SENT",
      totalCents: 123_000,
      erpOrderNumber: 70_010,
    });
    await insertOrder({ status: "CREDIT_BLOCKED", totalCents: 777_000 });
    await insertOrder({
      status: "SENDING",
      totalCents: 555_000,
      customerCode: "C0008",
    });
    const id = await waiting(2_680_000);

    const response = await queue(server);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      orders: [
        {
          id,
          customer: { code: "C0007", companyName: "Construtora Maracatu" },
          seller: "Patrícia Lins",
          totalCents: 2_680_000,
          availableCents: 2_500_000,
          exceedsCents: 180_000,
          creditLimitCents: 3_500_000,
          exceedsBasisPoints: 515,
          withinApprovalCeiling: true,
          justification: "Paga os títulos na sexta",
          forwardedAt: "2026-12-01T14:00:00.000Z",
        },
      ],
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  // 38.5: the queue counts the titles the submission counts, issued since the
  // receivables coverage start, so it shows the block the seller saw.
  it("leaves out an unpaid title issued before the coverage start", async () => {
    await setLimit("C0007", 1_000_000);
    await insertTitle(1, 250_000, { issuedOn: "2026-09-30" });
    await insertTitle(2, 100_000, { issuedOn: "2026-10-01" });
    const id = await waiting(950_000);

    const response = await queue();

    expect(response.body).toMatchObject({
      orders: [{ id, availableCents: 900_000, exceedsCents: 50_000 }],
    });
  });

  it("returns a negative available and an excess of zero", async () => {
    await setLimit("C0007", 10_000_000);
    await secondCustomer(100_000);
    await insertTitle(1, 300_000, { customerCode: "C0008" });
    const fits = await waiting(3_780, queuedAt, { id: idOf(1) });
    const owes = await waiting(3_780, queuedAt, {
      id: idOf(2),
      customerCode: "C0008",
    });

    const response = await queue();

    expect(response.body).toMatchObject({
      orders: [
        { id: fits, availableCents: 10_000_000, exceedsCents: 0 },
        { id: owes, availableCents: -200_000, exceedsCents: 203_780 },
      ],
    });
  });

  it("lists only the waiting orders, oldest forward first and ties by id", async () => {
    const hour = (n: number) => new Date(Date.UTC(2026, 11, 1, n));
    for (const status of [
      "DRAFT",
      "SENDING",
      "SENT",
      "SEND_ERROR",
      "CREDIT_BLOCKED",
      "APPROVED",
      "REJECTED",
    ] as const) {
      await insertOrder({
        status,
        totalCents: 1_000,
        forwards: [{ at: hour(1), justification: "Já decidido" }],
      });
    }
    await waiting(1_000, hour(12), { id: idOf(1) });
    await waiting(1_000, hour(10), { id: idOf(3) });
    await waiting(1_000, hour(10), { id: idOf(2) });
    // Forwarded twice: the latest forward is the one shown.
    await insertOrder({
      id: idOf(4),
      status: "AWAITING_FINANCE",
      totalCents: 1_000,
      forwards: [
        { at: hour(8), justification: "Primeira justificativa" },
        { at: hour(11), justification: "Segunda justificativa" },
      ],
    });

    const response = await queue();

    expect(response.status).toBe(200);
    const { orders } = response.body as {
      orders: { id: string; justification: string; forwardedAt: string }[];
    };
    expect(orders.map((order) => order.id)).toEqual([
      idOf(2),
      idOf(3),
      idOf(4),
      idOf(1),
    ]);
    expect(orders[2]).toMatchObject({
      justification: "Segunda justificativa",
      forwardedAt: "2026-12-01T11:00:00.000Z",
    });
  });

  it("is empty when nothing is waiting", async () => {
    await insertOrder({ status: "CREDIT_BLOCKED", totalCents: 1_000 });

    const response = await queue();

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ orders: [] });
  });

  it.each(["finance", "manager"] as const)("answers 200 to %s", async (who) => {
    await request(app).get(url).set(auth(sessions[who])).expect(200);
  });

  it.each(["patricia", "juliana", "admin"] as const)(
    "answers 403 to %s",
    async (who) => {
      await waiting(1_000);

      const response = await request(app).get(url).set(auth(sessions[who]));

      expect(response.status).toBe(403);
      expect(JSON.stringify(response.body)).not.toContain("Maracatu");
    },
  );

  it("answers 401 without a session", async () => {
    await request(app).get(url).expect(401);
  });

  // 38.3: a real waiting order, so that only the limit keeps the 11th call
  // away from the ERP.
  it("limits approvals to 10 a minute per user, before any ERP read", async () => {
    if (!postgres) throw new Error("Database was not started.");
    const fetch = vi.fn<typeof globalThis.fetch>();
    fetch
      .mockImplementationOnce(() =>
        Promise.resolve(
          Response.json({
            codigo: "C0007",
            razaoSocial: "Synthetic customer",
            cnpj: "00000000000191",
            cidade: "Recife",
            uf: "PE",
            segmento: "Commercial",
            limiteCreditoCentavos: 1_800,
            vendedor: "Patrícia Lins",
            dataCadastro: "2026-10-01",
            status: "ATIVO",
            atualizadoEm: "2026-11-29T00:00:00Z",
          }),
        ),
      )
      .mockImplementationOnce(() =>
        Promise.resolve(
          Response.json({
            dados: [],
            pagina: 1,
            tamanho: 20,
            total: 0,
            totalPaginas: 0,
          }),
        ),
      );
    const send = vi.fn<OrderSender["send"]>().mockResolvedValue({
      kind: "sent",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    const server = createApp({
      database: db(),
      environment: parseEnvironment({
        DATABASE_URL: postgres.url,
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        ERP_API_URL: "https://erp.example.test",
        ERP_API_KEY: "synthetic-erp-key",
        ORDER_PRICE_QUOTE_SECRET: "synthetic-test-secret-for-order-quotes",
        ERP_ORDER_WRITES: "on",
      }),
      orderSubmission: { sender: { send }, fetch },
    });
    const id = await waiting(1_890);
    const approve = () =>
      request(server)
        .post(`/api/v1/orders/${id}/approve`)
        .set(auth(sessions.finance));

    const statuses: number[] = [];
    for (let call = 0; call < 10; call += 1) {
      statuses.push((await approve()).status);
    }
    expect(statuses).toEqual([200, ...Array<number>(9).fill(409)]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledOnce();

    const refused = await approve();

    expect(refused.status).toBe(429);
    expect(refused.type).toBe("application/problem+json");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledOnce();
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

  it("keeps the texts of finance and the ERP out of logs and error answers", async () => {
    const texts = {
      justification: "synthetic-private-justification",
      reason: "synthetic-private-reason",
      authorizedBy: "synthetic-private-authorizer",
    };
    const key = "synthetic-erp-key";
    const upstream = "synthetic-private-erp-response";
    const insert = async (status: "CREDIT_BLOCKED" | "AWAITING_FINANCE") =>
      (
        await db().order.create({
          data: {
            customerCode: "C0007",
            sellerCode: "Patrícia Lins",
            createdByUserId: sessions.patricia.id,
            status,
            totalCents: 1_890,
            items: {
              create: {
                productCode: "P00012",
                quantity: 1,
                unitPriceCents: 1_890,
                needsReview: false,
              },
            },
          },
        })
      ).id;
    const customer = {
      codigo: "C0007",
      razaoSocial: "Synthetic customer",
      cnpj: "00000000000191",
      cidade: "Recife",
      uf: "PE",
      segmento: "Commercial",
      // Leave room for both attempts when the failed delivery remains in transit.
      limiteCreditoCentavos: 4_000,
      vendedor: "Patrícia Lins",
      dataCadastro: "2026-10-01",
      status: "ATIVO",
      atualizadoEm: "2026-11-29T00:00:00Z",
    };
    const refusal = (status: number) =>
      Response.json({ detail: upstream }, { status });
    // The ERP that fails the customer read, or the order request.
    const erp =
      (failing: "customer" | "order", status: number): typeof fetch =>
      (input, init) => {
        const message = new Request(input, init);
        const path = new URL(message.url).pathname;
        if (path.startsWith("/v1/clientes/")) {
          return Promise.resolve(
            failing === "customer" ? refusal(status) : Response.json(customer),
          );
        }
        if (path === "/v1/titulos") {
          return Promise.resolve(
            Response.json({
              dados: [],
              pagina: 1,
              tamanho: 50,
              total: 0,
              totalPaginas: 0,
            }),
          );
        }
        return Promise.resolve(
          refusal(message.method === "POST" ? status : 401),
        );
      };
    const logs = captureLogs();
    try {
      const approving = (fetch: typeof globalThis.fetch) =>
        createApp({
          database: db(),
          environment: parseEnvironment({
            DATABASE_URL: postgres?.url ?? "",
            NODE_ENV: "test",
            LOG_LEVEL: "info",
            ERP_API_URL: "https://erp.example.test",
            ERP_API_KEY: key,
            ORDER_PRICE_QUOTE_SECRET: "synthetic-test-secret-for-order-quotes",
            ERP_ORDER_WRITES: "on",
          }),
          orderSubmission: { fetch },
        });
      const approve = async (server: ReturnType<typeof createApp>) =>
        request(server)
          .post(`/api/v1/orders/${await insert("AWAITING_FINANCE")}/approve`)
          .set(auth(sessions.finance))
          .send({ authorizedBy: texts.authorizedBy });
      const forward = async (
        server: ReturnType<typeof createApp>,
        body: object,
      ) =>
        request(server)
          .post(`/api/v1/orders/${await insert("CREDIT_BLOCKED")}/forward`)
          .set(auth(sessions.patricia))
          .send(body);
      const reject = async (
        server: ReturnType<typeof createApp>,
        body: object,
      ) =>
        request(server)
          .post(`/api/v1/orders/${await insert("AWAITING_FINANCE")}/reject`)
          .set(auth(sessions.finance))
          .send(body);
      const broken = logged(["orderStatusChange"]);

      const responses = [
        await forward(broken, { justification: texts.justification }),
        await reject(broken, { reason: texts.reason }),
        await forward(app, { ...texts }),
        await reject(app, { reason: texts.reason, other: texts.reason }),
        await approve(approving(erp("customer", 401))),
        await approve(approving(erp("order", 503))),
        await approve(approving(erp("order", 422))),
      ];

      expect(responses.map((response) => response.status)).toEqual([
        500, 500, 400, 400, 503, 503, 422,
      ]);
      const written =
        logs.output() +
        responses.map((response) => JSON.stringify(response.body)).join("");
      expect(logs.output()).not.toBe("");
      for (const fragment of [...Object.values(texts), key, upstream]) {
        expect(written).not.toContain(fragment);
      }
    } finally {
      logs.stop();
    }
  });
});
