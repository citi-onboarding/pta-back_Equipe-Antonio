import express from "express";
import request from "supertest";
import {
  afterAll,
  assert,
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
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import type {
  OrderStatus,
  Role,
} from "../../shared/database/generated/enums.js";
import { createErpClient } from "../../shared/erp/erp-client.js";
import { problemHandler } from "../../shared/http/problem.js";
import { createOrdersDeliveryRepository } from "./orders-delivery.repository.js";
import { createOrdersRepository } from "./orders.repository.js";
import { createOrdersRouter } from "./orders.router.js";
import { createOrderSender } from "./orders.sender.js";
import { createOrdersService } from "./orders.service.js";

// The whole send path against PostgreSQL, with the ERP faked at `fetch`.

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

function db(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

const apiKey = "synthetic-erp-key";
const erpUrl = "https://erp.synthetic.test";
const start = new Date("2026-12-04T15:00:00.000Z");
const problemType = (name: string) =>
  `https://node-boilerplate.dev/problems/${name}`;

interface ErpCall {
  method: string;
  path: string;
  idempotencyKey: string | null;
  body: string;
}

interface SentBody {
  cliente: string;
  itens: { produto: string; quantidade: number }[];
  referenciaPortal: string;
}

function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

function upstreamProblem(status: number, extra: object = {}) {
  return new Response(
    JSON.stringify({ detail: "synthetic-upstream-secret", ...extra }),
    { status, headers: { "Content-Type": "application/problem+json" } },
  );
}

/** An ERP that keeps the orders it created, by idempotency key. */
function fakeErp() {
  const calls: ErpCall[] = [];
  const orders = new Map<string, Record<string, unknown>>();
  let price = 1_890;
  let next = 70_001;
  let customerStatus = "ATIVO";

  function create(key: string, body: SentBody) {
    const existing = orders.get(key);
    if (existing) return existing;
    const itens = body.itens.map((item) => ({
      ...item,
      precoUnitarioCentavos: price,
    }));
    const order = {
      numero: next++,
      status: "RECEBIDO",
      cliente: body.cliente,
      itens,
      valorTotalCentavos: itens.reduce(
        (sum, item) => sum + item.quantidade * price,
        0,
      ),
      referenciaPortal: body.referenciaPortal,
    };
    orders.set(key, order);
    return order;
  }

  const posts: ((
    accept: () => Response,
    create_: () => void,
  ) => Response | Promise<Response>)[] = [];
  const listings: (() => Response | Promise<Response>)[] = [];
  let beforeTitles = () => Promise.resolve();

  const transport: typeof fetch = async (input, init) => {
    const message = new Request(input, init);
    const url = new URL(message.url);
    const body = await message.text();
    calls.push({
      method: message.method,
      path: url.pathname,
      idempotencyKey: message.headers.get("Idempotency-Key"),
      body,
    });
    if (url.pathname === "/v1/clientes/C0010") {
      return Response.json({
        codigo: "C0010",
        razaoSocial: "Synthetic customer",
        cnpj: "00000000000191",
        cidade: "Recife",
        uf: "PE",
        segmento: "Construtoras",
        limiteCreditoCentavos: 1_000_000,
        vendedor: "Patrícia Lins",
        dataCadastro: "2026-10-01",
        status: customerStatus,
        atualizadoEm: "2026-12-01T00:00:00Z",
      });
    }
    if (url.pathname === "/v1/titulos") {
      await beforeTitles();
      return Response.json({
        dados: [],
        pagina: 1,
        tamanho: 50,
        total: 0,
        totalPaginas: 0,
      });
    }
    if (message.method === "POST") {
      const key = message.headers.get("Idempotency-Key") ?? "";
      const parsed = JSON.parse(body) as SentBody;
      const accept = () => Response.json(create(key, parsed), { status: 201 });
      const scripted = posts.shift();
      return scripted ? scripted(accept, () => create(key, parsed)) : accept();
    }
    const scripted = listings.shift();
    if (scripted) return scripted();
    const dados = [...orders.values()];
    return Response.json({
      dados,
      pagina: 1,
      tamanho: 50,
      total: dados.length,
      totalPaginas: dados.length === 0 ? 0 : 1,
    });
  };

  const count = (method: string, path: string) =>
    calls.filter((call) => call.method === method && call.path === path).length;

  return {
    transport,
    calls,
    orders,
    posts,
    listings,
    create,
    postCalls: () => calls.filter((call) => call.method === "POST"),
    postCount: () => count("POST", "/v1/pedidos"),
    holdTitles: (hold: () => Promise<void>) => {
      beforeTitles = hold;
    },
    setPrice: (cents: number) => {
      price = cents;
    },
    setCustomerStatus: (status: string) => {
      customerStatus = status;
    },
  };
}

const users = {} as Record<
  "patricia" | "juliana" | "noCode" | "manager" | "finance" | "admin",
  string
>;
let session: { id: string; role: Role } | undefined;
let at = start;
let erp = fakeErp();
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const requestLog = vi.fn();

const advance = (ms: number) => {
  at = new Date(at.getTime() + ms);
};

function service() {
  const now = () => at;
  const client = createErpClient({
    baseUrl: erpUrl,
    apiKey,
    fetch: erp.transport,
    now: () => at.getTime(),
    wait: () => Promise.resolve(),
  });
  return createOrdersService(createOrdersRepository(db()), now, {
    erp: client,
    sender: createOrderSender({
      erp: client,
      repository: createOrdersDeliveryRepository(db()),
      logger,
      now,
    }),
    quoteSecret: "synthetic-test-secret-for-order-quotes",
    logger,
  });
}

function server() {
  const app = express();
  app.use(express.json());
  app.use(
    (
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      Object.assign(req, { log: { error: requestLog } });
      res.locals.authenticatedUser =
        session === undefined
          ? undefined
          : { ...session, email: "u@example.com" };
      next();
    },
  );
  app.use("/orders", createOrdersRouter(service()));
  app.use(problemHandler);
  return app;
}

// `then` starts the request, so that two calls really run at the same time.
const submit = (id: string) =>
  request(server())
    .post(`/orders/${id}/submit`)
    .then((response) => response);
const retry = (id: string) =>
  request(server())
    .post(`/orders/${id}/retry`)
    .then((response) => response);

function sign(key: keyof typeof users, role: Role) {
  session = { id: users[key], role };
}

beforeEach(async () => {
  at = start;
  erp = fakeErp();
  logger.warn.mockClear();
  logger.error.mockClear();
  requestLog.mockClear();
  await db().$executeRawUnsafe(
    "TRUNCATE order_status_changes, order_items, orders, receivables, customers, products, users CASCADE",
  );
  const people = [
    ["patricia", "SELLER", "Patrícia Lins"],
    ["juliana", "SELLER", "Juliana Freitas"],
    ["noCode", "SELLER", null],
    ["manager", "MANAGER", null],
    ["finance", "FINANCE", null],
    ["admin", "ADMIN", null],
  ] as const;
  for (const [key, role, sellerCode] of people) {
    const user = await db().user.create({
      data: {
        email: `${key.toLowerCase()}@example.com`,
        passwordHash: "x",
        role,
        sellerCode,
      },
    });
    users[key] = user.id;
  }
  await db().customer.create({
    data: {
      erpCode: "C0010",
      companyName: "Synthetic customer",
      cnpj: "00000000000191",
      city: "Recife",
      state: "PE",
      segment: "Construtoras",
      creditLimitCents: 1_000_000,
      sellerCode: "Patrícia Lins",
      registeredOn: new Date("2026-10-01T00:00:00Z"),
      status: "ATIVO",
      erpUpdatedAt: start,
    },
  });
  await db().product.create({
    data: {
      erpCode: "P00012",
      description: "Synthetic product",
      category: "Cabos",
      unit: "UN",
      listPriceCents: 1_890,
      active: true,
      erpUpdatedAt: start,
    },
  });
  sign("patricia", "SELLER");
});

async function insertOrder(status: OrderStatus = "DRAFT") {
  const order = await db().order.create({
    data: {
      customerCode: "C0010",
      createdByUserId: users.patricia,
      sellerCode: "Patrícia Lins",
      status,
      totalCents: 3_780,
      updatedAt: start,
      items: {
        create: [
          {
            productCode: "P00012",
            quantity: 2,
            unitPriceCents: 1_890,
            needsReview: false,
          },
        ],
      },
    },
  });
  return order.id;
}

async function read(id: string) {
  const order = await db().order.findUniqueOrThrow({
    where: { id },
    include: { items: true, statusChanges: { orderBy: { id: "asc" } } },
  });
  return {
    status: order.status,
    erpOrderNumber: order.erpOrderNumber,
    totalCents: order.totalCents,
    prices: order.items.map((item) => item.unitPriceCents),
    path: order.statusChanges.map(
      (change) => `${change.fromStatus ?? ""}>${change.toStatus}`,
    ),
    changes: order.statusChanges,
  };
}

async function failingStatus(
  statuses: OrderStatus[],
  run: () => Promise<void>,
) {
  const list = statuses.map((status) => `'${status}'`).join(", ");
  await db().$executeRawUnsafe(`
    CREATE FUNCTION fail_send_audit() RETURNS trigger AS $$
    BEGIN
      IF NEW.to_status IN (${list}) THEN
        RAISE EXCEPTION 'synthetic-database-secret';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql`);
  await db().$executeRawUnsafe(`
    CREATE TRIGGER fail_send_audit BEFORE INSERT ON order_status_changes
    FOR EACH ROW EXECUTE FUNCTION fail_send_audit()`);
  try {
    await run();
  } finally {
    await db().$executeRawUnsafe(
      "DROP TRIGGER fail_send_audit ON order_status_changes",
    );
    await db().$executeRawUnsafe("DROP FUNCTION fail_send_audit()");
  }
}

describe("submitting to the ERP", () => {
  it("creates the order once and stores its number", async () => {
    const id = await insertOrder();

    const response = await submit(id);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    expect(erp.postCalls()).toEqual([
      {
        method: "POST",
        path: "/v1/pedidos",
        idempotencyKey: id,
        body: JSON.stringify({
          cliente: "C0010",
          itens: [{ produto: "P00012", quantidade: 2 }],
          referenciaPortal: id,
        }),
      },
    ]);
    const stored = await read(id);
    expect(stored).toMatchObject({
      status: "SENT",
      erpOrderNumber: 70_001,
      path: ["DRAFT>SENDING", "SENDING>SENT"],
    });
    expect(stored.changes[1]).toMatchObject({
      changedByUserId: users.patricia,
      changedAt: start,
      note: null,
    });
  });

  it("sends once when the button is clicked twice at the same time", async () => {
    const id = await insertOrder();
    const bothChecked = gate();
    let reads = 0;
    erp.holdTitles(async () => {
      reads += 1;
      if (reads === 2) bothChecked.open();
      await bothChecked.opened;
    });
    const refused = gate();
    erp.posts.push(async (accept) => {
      await refused.opened;
      return accept();
    });

    const clicks = [submit(id), submit(id)];
    const loser = await Promise.race(clicks);
    refused.open();
    const responses = await Promise.all(clicks);

    expect(loser.body).toMatchObject({
      type: problemType("order-being-sent"),
      detail: "Este pedido já está sendo enviado.",
    });
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    expect(erp.postCount()).toBe(1);
    expect((await read(id)).path).toEqual(["DRAFT>SENDING", "SENDING>SENT"]);
  }, 20_000);

  it.each([502, 503, 504])(
    "adopts an order the ERP created while answering %i",
    async (status) => {
      const id = await insertOrder();
      erp.posts.push((_accept, create) => {
        create();
        return upstreamProblem(status);
      });

      const response = await submit(id);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        status: "SENT",
        erpOrderNumber: 70_001,
        valuesChanged: false,
      });
      expect(erp.postCount()).toBe(1);
    },
  );

  it("retries after an outage with the same key and body, checking only the customer again", async () => {
    const id = await insertOrder();
    erp.posts.push(() => upstreamProblem(503));

    const failed = await submit(id);

    expect(failed.status).toBe(503);
    expect(failed.body).toMatchObject({
      type: problemType("order-send-failed"),
    });
    expect(await read(id)).toMatchObject({
      status: "SEND_ERROR",
      path: ["DRAFT>SENDING", "SENDING>SEND_ERROR"],
    });
    await db().product.update({
      where: { erpCode: "P00012" },
      data: { listPriceCents: 9_999, active: false },
    });
    await db().customer.update({
      where: { erpCode: "C0010" },
      data: { status: "BLOQUEADO", creditLimitCents: 0 },
    });
    advance(30_000);
    const before = erp.calls.length;

    const again = await retry(id);

    expect(again.status).toBe(200);
    // One search of the ERP orders, before the customer reads (D68).
    expect(erp.calls.slice(before).map((call) => call.method)).toEqual([
      "GET",
      "GET",
      "GET",
      "POST",
    ]);
    expect(erp.calls.slice(before).map((call) => call.path)).toEqual([
      "/v1/pedidos",
      "/v1/clientes/C0010",
      "/v1/titulos",
      "/v1/pedidos",
    ]);
    const [first, second] = erp.postCalls();
    assert.isDefined(first);
    expect(second).toEqual(first);
    expect((await read(id)).path.slice(2)).toEqual([
      "SEND_ERROR>SENDING",
      "SENDING>SENT",
    ]);
  });

  it("never creates a second order after a timeout that is listed later", async () => {
    const id = await insertOrder();
    erp.posts.push(() => Promise.reject(new TypeError("synthetic timeout")));
    expect((await submit(id)).status).toBe(503);
    const [post] = erp.postCalls();
    assert.isDefined(post);
    erp.create(id, JSON.parse(post.body) as SentBody);
    advance(30_000);

    const response = await retry(id);

    expect(response.body).toEqual({
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    expect(erp.postCount()).toBe(1);
  });

  it("returns a refused order to the seller for adjustment", async () => {
    const id = await insertOrder();
    erp.posts.push(() =>
      upstreamProblem(422, {
        erros: [{ campo: "itens.0.produto", mensagem: "produto inativo" }],
      }),
    );

    const response = await submit(id);

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      type: problemType("order-refused-by-erp"),
      detail: "O ERP recusou o produto P00012.",
      productCodes: ["P00012"],
    });
    const stored = await read(id);
    expect(stored).toMatchObject({
      status: "DRAFT",
      path: ["DRAFT>SENDING", "SENDING>DRAFT"],
    });
    expect(stored.changes[1]?.note).toBe("O ERP recusou o produto P00012.");
    await request(server())
      .put(`/orders/${id}/items`)
      .send({ items: [{ productCode: "P00012", quantity: 1 }] })
      .expect(200);
  });

  it.each([429, 401, 400])(
    "keeps SEND_ERROR after one request answered %i, without a search",
    async (status) => {
      const id = await insertOrder();
      erp.posts.push(() => upstreamProblem(status));

      const response = await submit(id);

      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({
        type: problemType("order-send-failed"),
      });
      expect(erp.postCount()).toBe(1);
      expect(
        erp.calls.filter(
          (call) => call.method === "GET" && call.path === "/v1/pedidos",
        ),
      ).toEqual([]);
      const stored = await read(id);
      expect(stored).toMatchObject({
        status: "SEND_ERROR",
        path: ["DRAFT>SENDING", "SENDING>SEND_ERROR"],
      });
      expect(stored.changes[1]?.note).toBeNull();
    },
  );

  it("keeps SEND_ERROR and raises an alert on a key conflict", async () => {
    const id = await insertOrder();
    erp.posts.push(() => upstreamProblem(409));

    expect((await submit(id)).status).toBe(503);

    expect((await read(id)).status).toBe("SEND_ERROR");
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      { code: "ORDER_ERP_KEY_CONFLICT", orderId: id, status: 409 },
      expect.any(String),
    );
  });

  it("stores the values the ERP applied", async () => {
    const id = await insertOrder();
    erp.setPrice(1_940);

    const response = await submit(id);

    // D67: the answer tells the seller that the ERP values apply.
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: true,
    });

    const stored = await read(id);
    expect(stored).toMatchObject({
      status: "SENT",
      totalCents: 3_880,
      prices: [1_940],
    });
    expect(stored.changes[1]?.note).toBe(
      "O ERP aplicou preços diferentes dos do portal; os valores do pedido foram atualizados.",
    );
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { code: "ORDER_ERP_TOTAL_DIFFERS", orderId: id },
      expect.any(String),
    );
  });

  it.each([
    { stored: ["SENT"] as OrderStatus[], left: "SEND_ERROR", waitMs: 30_000 },
    {
      stored: ["SENT", "SEND_ERROR"] as OrderStatus[],
      left: "SENDING",
      waitMs: 120_001,
    },
  ])(
    "recovers an accepted order left in $left by a storage failure",
    async ({ stored, left, waitMs }) => {
      const id = await insertOrder();

      await failingStatus(stored, async () => {
        const response = await submit(id);
        expect(response.status).toBe(503);
        expect(response.text).not.toContain("synthetic");
      });
      expect((await read(id)).status).toBe(left);
      advance(waitMs);

      const response = await retry(id);

      expect(response.body).toEqual({
        status: "SENT",
        erpOrderNumber: 70_001,
        valuesChanged: false,
      });
      expect(erp.postCount()).toBe(1);
    },
  );
});

describe("reading a delivered order", () => {
  it("shows the ERP number in the order detail, and null before the delivery", async () => {
    const id = await insertOrder();
    const detail = () =>
      request(server())
        .get(`/orders/${id}`)
        .then((response) => response);

    const draft = await detail();
    expect(draft.status).toBe(200);
    expect(draft.body).toMatchObject({ status: "DRAFT", erpOrderNumber: null });

    expect((await submit(id)).status).toBe(200);

    const sent = await detail();
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ status: "SENT", erpOrderNumber: 70_001 });
  });
});

describe("repeating a delivery", () => {
  it("refuses to send a sent order again", async () => {
    const id = await insertOrder();
    await submit(id);
    const calls = erp.calls.length;

    const again = await submit(id);
    const retried = await retry(id);

    expect(again.body).toMatchObject({ type: problemType("order-not-draft") });
    expect(retried.body).toMatchObject({
      type: problemType("order-not-retryable"),
    });
    expect([again.status, retried.status]).toEqual([409, 409]);
    expect(erp.calls).toHaveLength(calls);
    expect((await read(id)).erpOrderNumber).toBe(70_001);
  });

  it.each([
    { name: "a failed order", status: "SEND_ERROR" as const, waitMs: 30_000 },
    { name: "a stuck delivery", status: "SENDING" as const, waitMs: 120_001 },
  ])(
    "posts once for two retries of $name at the same time",
    async ({ status, waitMs }) => {
      const id = await insertOrder(status);
      advance(waitMs);
      const refused = gate();
      erp.posts.push(async (accept) => {
        await refused.opened;
        return accept();
      });

      const clicks = [retry(id), retry(id)];
      const loser = await Promise.race(clicks);
      refused.open();
      const responses = await Promise.all(clicks);

      expect(loser.body).toMatchObject({
        type: problemType("order-being-sent"),
      });
      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 409,
      ]);
      expect(erp.postCount()).toBe(1);
    },
    20_000,
  );

  // D65: the ERP may still be creating the order of the failed attempt.
  it("answers a retry within 30 seconds of a failure without calling the ERP", async () => {
    const id = await insertOrder();
    erp.posts.push(() => upstreamProblem(503));
    expect((await submit(id)).status).toBe(503);
    const calls = erp.calls.length;
    const failed = await read(id);

    for (const waitMs of [0, 29_999]) {
      advance(waitMs);
      const response = await retry(id);

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        type: problemType("order-being-sent"),
      });
    }
    expect(erp.calls).toHaveLength(calls);
    expect(await read(id)).toEqual(failed);

    advance(1);
    expect((await retry(id)).status).toBe(200);
  });

  // D68: RN-02 also holds for a retry.
  it.each(["BLOQUEADO", "INATIVO"])(
    "keeps SEND_ERROR and posts nothing when the ERP now has the customer as %s",
    async (status) => {
      const id = await insertOrder();
      erp.posts.push(() => upstreamProblem(503));
      expect((await submit(id)).status).toBe(503);
      const failed = await read(id);
      erp.setCustomerStatus(status);
      advance(30_000);
      const before = erp.calls.length;

      const response = await retry(id);

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        type: problemType("customer-not-eligible"),
        reasons: [
          status === "BLOQUEADO" ? "CUSTOMER_BLOCKED" : "CUSTOMER_INACTIVE",
        ],
      });
      expect(erp.calls.slice(before).map((call) => call.path)).toEqual([
        "/v1/pedidos",
        "/v1/clientes/C0010",
        "/v1/titulos",
      ]);
      expect(erp.postCount()).toBe(1);
      expect(await read(id)).toEqual(failed);
    },
  );

  // D68 only bars an order the ERP does not hold: one it already created is
  // recorded, whatever happened to the customer since.
  it("records the order the ERP already holds even when the customer is now blocked", async () => {
    const id = await insertOrder();
    erp.posts.push(() => Promise.reject(new TypeError("synthetic timeout")));
    expect((await submit(id)).status).toBe(503);
    expect((await read(id)).status).toBe("SEND_ERROR");
    const [post] = erp.postCalls();
    assert.isDefined(post);
    erp.create(id, JSON.parse(post.body) as SentBody);
    erp.setCustomerStatus("BLOQUEADO");
    advance(30_000);
    const before = erp.calls.length;

    const response = await retry(id);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    expect(erp.calls.slice(before).map((call) => call.path)).toEqual([
      "/v1/pedidos",
    ]);
    expect(erp.postCount()).toBe(1);
    expect((await read(id)).status).toBe("SENT");
  });

  it("leaves a delivery of less than 2 minutes alone", async () => {
    const id = await insertOrder("SENDING");
    advance(119_000);

    const response = await retry(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      type: problemType("order-being-sent"),
    });
    expect(erp.calls).toEqual([]);
    expect((await read(id)).path).toEqual([]);
  });

  it("searches the ERP before posting when it takes over a stuck delivery", async () => {
    const id = await insertOrder("SENDING");
    await db().orderStatusChange.create({
      data: {
        orderId: id,
        fromStatus: "DRAFT",
        toStatus: "SENDING",
        changedByUserId: users.patricia,
        changedAt: start,
      },
    });
    advance(120_001);

    expect((await retry(id)).status).toBe(200);

    expect(erp.calls.map((call) => call.path)).toEqual([
      "/v1/pedidos",
      "/v1/clientes/C0010",
      "/v1/titulos",
      "/v1/pedidos",
    ]);
    expect(erp.calls.map((call) => call.method)).toEqual([
      "GET",
      "GET",
      "GET",
      "POST",
    ]);
    const stored = await read(id);
    expect(stored.path).toEqual([
      "DRAFT>SENDING",
      "SENDING>SEND_ERROR",
      "SEND_ERROR>SENDING",
      "SENDING>SENT",
    ]);
    expect(stored.changes.map((change) => change.note)).toEqual([
      null,
      "Registrado pelo sistema: o envio anterior ficou sem resposta e foi retomado.",
      null,
      null,
    ]);
  });
});

describe("an attempt that was taken over", () => {
  /** Starts a submission, holds its post and takes the delivery over. */
  async function superseded() {
    const id = await insertOrder();
    const oldPosted = gate();
    const oldAnswer = gate();
    let answerOld: (accept: () => Response) => Response = (accept) => accept();
    erp.posts.push(async (accept) => {
      oldPosted.open();
      await oldAnswer.opened;
      return answerOld(accept);
    });
    const old = submit(id);
    await oldPosted.opened;
    advance(120_001);
    return {
      id,
      finishOld: (answer: (accept: () => Response) => Response) => {
        answerOld = answer;
        oldAnswer.open();
        return old;
      },
    };
  }

  it.each([503, 422])(
    "writes nothing over the newer claim after a %i",
    async (status) => {
      const { id, finishOld } = await superseded();
      const newPosted = gate();
      const newAnswer = gate();
      erp.posts.push(async (accept) => {
        newPosted.open();
        await newAnswer.opened;
        return accept();
      });
      const newer = retry(id);
      await newPosted.opened;
      const claimed = await read(id);

      const old = await finishOld(() => upstreamProblem(status));

      expect(old.status).toBe(503);
      expect(await read(id)).toEqual(claimed);
      newAnswer.open();
      expect((await newer).status).toBe(200);
    },
    20_000,
  );

  it("writes nothing over the newer claim when storing its own result fails", async () => {
    const { id, finishOld } = await superseded();
    const newPosted = gate();
    const newAnswer = gate();
    erp.posts.push(async (accept) => {
      newPosted.open();
      await newAnswer.opened;
      return accept();
    });
    const newer = retry(id);
    await newPosted.opened;
    const claimed = await read(id);

    await failingStatus(["SENT"], async () => {
      const old = await finishOld((accept) => accept());
      expect(old.status).toBe(503);
    });

    expect(await read(id)).toEqual(claimed);
    newAnswer.open();
    expect((await newer).status).toBe(200);
    expect((await read(id)).status).toBe("SENT");
  }, 20_000);

  it("still marks SENT, once, when it is accepted after all", async () => {
    const { id, finishOld } = await superseded();
    erp.posts.push(() => upstreamProblem(429));
    expect((await retry(id)).status).toBe(503);
    expect((await read(id)).status).toBe("SEND_ERROR");

    const old = await finishOld((accept) => accept());

    expect(old.status).toBe(200);
    const stored = await read(id);
    expect(stored.status).toBe("SENT");
    expect(stored.path.filter((step) => step.endsWith(">SENT"))).toHaveLength(
      1,
    );
  }, 20_000);
});

describe("retry access", () => {
  it.each([
    { name: "no session", who: undefined, status: 401 },
    { name: "a manager", who: ["manager", "MANAGER"], status: 403 },
    { name: "finance", who: ["finance", "FINANCE"], status: 403 },
    { name: "an administrator", who: ["admin", "ADMIN"], status: 403 },
    { name: "another seller", who: ["juliana", "SELLER"], status: 403 },
    { name: "a seller without code", who: ["noCode", "SELLER"], status: 403 },
  ] as const)("refuses $name", async ({ who, status }) => {
    const id = await insertOrder("SEND_ERROR");
    if (who === undefined) session = undefined;
    else sign(who[0], who[1]);

    expect((await retry(id)).status).toBe(status);

    expect(erp.calls).toEqual([]);
    expect((await read(id)).status).toBe("SEND_ERROR");
  });

  it("refuses the owner after the customer left the portfolio", async () => {
    const id = await insertOrder("SEND_ERROR");
    await db().customer.update({
      where: { erpCode: "C0010" },
      data: { sellerCode: "Juliana Freitas" },
    });

    expect((await retry(id)).status).toBe(403);
    expect(erp.calls).toEqual([]);
  });

  it("answers 404 for an unknown order and 400 for a malformed id", async () => {
    expect((await retry("99999999-9999-4999-8999-999999999999")).status).toBe(
      404,
    );
    expect((await retry("not-a-uuid")).status).toBe(400);
    expect(erp.calls).toEqual([]);
  });
});

describe("approved orders", () => {
  it("delivers an approved order once, even when asked twice", async () => {
    const id = await insertOrder("APPROVED");
    const deliver = () => service().sendApprovedOrder(id, users.finance);

    const results = await Promise.allSettled([deliver(), deliver()]);

    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(erp.postCount()).toBe(1);
    const stored = await read(id);
    expect(stored.path).toEqual(["APPROVED>SENDING", "SENDING>SENT"]);
    expect(stored.changes.map((change) => change.changedByUserId)).toEqual([
      users.finance,
      users.finance,
    ]);
  });

  it.each(["DRAFT", "SEND_ERROR", "SENDING", "SENT", "REJECTED"] as const)(
    "changes nothing for a %s order",
    async (status) => {
      const id = await insertOrder(status);

      await expect(
        service().sendApprovedOrder(id, users.finance),
      ).rejects.toMatchObject({
        status: 409,
        type: problemType("order-not-approved"),
      });

      expect(erp.calls).toEqual([]);
      expect(await read(id)).toMatchObject({ status, path: [] });
    },
  );
});

describe("what a failed delivery exposes", () => {
  it.each([503, 401, 409, 422, 500])(
    "has no key, address or ERP body after a %i",
    async (status) => {
      const id = await insertOrder();
      erp.posts.push(() => upstreamProblem(status));
      erp.listings.push(() => upstreamProblem(500));

      const response = await submit(id);

      const everything = JSON.stringify([
        response.body,
        response.headers,
        logger.warn.mock.calls,
        logger.error.mock.calls,
        requestLog.mock.calls,
      ]);
      expect(everything).not.toMatch(
        /synthetic-erp-key|synthetic-upstream-secret|erp\.synthetic\.test/,
      );
      expect(
        JSON.stringify([logger.warn.mock.calls, logger.error.mock.calls]),
      ).not.toMatch(/C0010|P00012|1890|3780/);
    },
  );
});
