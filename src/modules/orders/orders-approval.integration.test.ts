import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { noOrderImports } from "../../../tests/support/no-order-imports.js";
import { failingStatus } from "../../../tests/support/failing-status.js";
import {
  fakeErp,
  gate,
  upstreamProblem,
  type SentBody,
} from "../../../tests/support/fake-orders-erp.js";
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
import {
  createFinanceQueueRouter,
  createOrdersRouter,
} from "./orders.router.js";
import { createOrderSender } from "./orders.sender.js";
import { createOrdersService } from "./orders.service.js";

// The financial approval against PostgreSQL, with the ERP faked at `fetch`.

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

const start = new Date("2026-12-04T15:00:00.000Z");
const problemType = (name: string) =>
  `https://node-boilerplate.dev/problems/${name}`;
const unknownId = "99999999-9999-4999-8999-999999999999";
const justification =
  "Cliente paga os títulos na sexta, confirmado com o Sérgio por telefone";

const reason = "Cliente com acordo vencido; aguardar o pagamento";

const users = {} as Record<
  "patricia" | "juliana" | "manager" | "finance" | "admin",
  string
>;
let session: { id: string; role: Role } | undefined;
let at = start;
let erp = fakeErp();
const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

// 35.1: the anchor of every ERP order search, in order.
const anchors: (Date | undefined)[] = [];

const advance = (ms: number) => {
  at = new Date(at.getTime() + ms);
};

function service() {
  const now = () => at;
  const base = createErpClient({
    baseUrl: "https://erp.synthetic.test",
    apiKey: "synthetic-erp-key",
    fetch: erp.transport,
    now: () => at.getTime(),
    wait: () => Promise.resolve(),
  });
  const client: typeof base = {
    ...base,
    findOrdersByReference: (reference, options) => {
      anchors.push(options.notBefore);
      return base.findOrdersByReference(reference, options);
    },
  };
  return createOrdersService(
    createOrdersRepository(db()),
    now,
    noOrderImports,
    {
      erp: client,
      sender: createOrderSender({
        erp: client,
        repository: createOrdersDeliveryRepository(db()),
        logger,
        now,
      }),
      quoteSecret: "synthetic-test-secret-for-order-quotes",
      logger,
    },
  );
}

function server(ordersService = service()) {
  const app = express();
  app.use(express.json());
  app.use(
    (
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      Object.assign(req, { log: { error: () => undefined } });
      res.locals.authenticatedUser =
        session === undefined
          ? undefined
          : { ...session, email: "u@example.com" };
      next();
    },
  );
  app.use("/orders", createOrdersRouter(ordersService));
  app.use("/finance-queue", createFinanceQueueRouter(ordersService));
  app.use(problemHandler);
  return app;
}

// `then` starts the request, so that two calls really run at the same time.
const submit = (id: string) =>
  request(server())
    .post(`/orders/${id}/submit`)
    .then((response) => response);
const forward = (id: string, body: object = { justification }) =>
  request(server())
    .post(`/orders/${id}/forward`)
    .send(body)
    .then((response) => response);

const retry = (id: string) =>
  request(server())
    .post(`/orders/${id}/retry`)
    .then((response) => response);
const reject = (id: string, body: object = { reason }) =>
  request(server())
    .post(`/orders/${id}/reject`)
    .send(body)
    .then((response) => response);

const approve = (id: string, body?: object) => {
  const call = request(server()).post(`/orders/${id}/approve`);
  return (body === undefined ? call : call.send(body)).then(
    (response) => response,
  );
};

function sign(key: keyof typeof users, role: Role) {
  session = { id: users[key], role };
}

beforeEach(async () => {
  at = start;
  erp = fakeErp();
  anchors.length = 0;
  await db().$executeRawUnsafe(
    "TRUNCATE order_status_changes, order_items, orders, receivables, customers, products, users CASCADE",
  );
  const people = [
    ["patricia", "SELLER", "Patrícia Lins"],
    ["juliana", "SELLER", "Juliana Freitas"],
    ["manager", "MANAGER", null],
    ["finance", "FINANCE", null],
    ["admin", "ADMIN", null],
  ] as const;
  for (const [key, role, sellerCode] of people) {
    const user = await db().user.create({
      data: {
        email: `${key}@example.com`,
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

// Two units at 1 890: a total of 3 780 cents.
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
    updatedAt: order.updatedAt,
    path: order.statusChanges.map(
      (change) => `${change.fromStatus ?? ""}>${change.toStatus}`,
    ),
    changes: order.statusChanges,
  };
}

/** An order that a real submission blocked by the limit alone. */
async function blockedByLimit() {
  erp.setCreditLimit(3_500);
  const id = await insertOrder();
  const blocked = await submit(id);
  expect(blocked.body).toMatchObject({ reasons: ["CREDIT_LIMIT"] });
  expect((await read(id)).status).toBe("CREDIT_BLOCKED");
  return id;
}

describe("forwarding a blocked order to finance", () => {
  it("waits for finance with the justification, by the seller, without the ERP", async () => {
    const id = await blockedByLimit();
    const calls = erp.calls.length;
    advance(60_000);

    const response = await forward(id, {
      justification: `  ${justification}\n `,
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "AWAITING_FINANCE" });
    expect(erp.calls.length).toBe(calls);
    const stored = await read(id);
    expect(stored).toMatchObject({
      status: "AWAITING_FINANCE",
      updatedAt: at,
      path: ["DRAFT>CREDIT_BLOCKED", "CREDIT_BLOCKED>AWAITING_FINANCE"],
    });
    expect(stored.changes[1]).toMatchObject({
      changedByUserId: users.patricia,
      changedAt: at,
      note: justification,
    });
  });

  it.each([
    {
      name: "9 characters after trimming",
      body: { justification: `  ${"a".repeat(9)}  ` },
    },
    { name: "only spaces", body: { justification: " ".repeat(20) } },
    { name: "501 characters", body: { justification: "a".repeat(501) } },
    { name: "no justification", body: {} },
    { name: "a number", body: { justification: 1_234_567_890 } },
    { name: "a NUL character", body: { justification: "paga na sexta\u0000" } },
    { name: "an extra key", body: { justification, totalCents: 1 } },
  ])("refuses $name", async ({ body }) => {
    const id = await insertOrder("CREDIT_BLOCKED");

    const response = await forward(id, body);

    expect(response.status).toBe(400);
    expect(await read(id)).toMatchObject({
      status: "CREDIT_BLOCKED",
      path: [],
    });
  });

  it("refuses a request without a body and an id that is not a UUID", async () => {
    const id = await insertOrder("CREDIT_BLOCKED");

    await request(server()).post(`/orders/${id}/forward`).expect(400);
    expect((await forward("not-a-uuid")).status).toBe(400);
    expect((await read(id)).path).toEqual([]);
  });

  it.each([10, 500])("accepts %i characters", async (length) => {
    const id = await insertOrder("CREDIT_BLOCKED");

    const response = await forward(id, { justification: "a".repeat(length) });

    expect(response.status).toBe(200);
    expect((await read(id)).changes[0]?.note).toBe("a".repeat(length));
  });
});

describe("who may forward", () => {
  async function expectUnchanged(id: string) {
    expect(await read(id)).toMatchObject({
      status: "CREDIT_BLOCKED",
      path: [],
    });
  }

  it.each([
    { name: "no session", user: undefined, role: undefined, status: 401 },
    { name: "a manager", user: "manager", role: "MANAGER", status: 403 },
    { name: "finance", user: "finance", role: "FINANCE", status: 403 },
    { name: "an admin", user: "admin", role: "ADMIN", status: 403 },
    { name: "another seller", user: "juliana", role: "SELLER", status: 404 },
  ] as const)("answers $status to $name", async ({ user, role, status }) => {
    const id = await insertOrder("CREDIT_BLOCKED");
    if (user === undefined || role === undefined) session = undefined;
    else sign(user, role);

    const response = await forward(id);

    expect(response.status).toBe(status);
    await expectUnchanged(id);
  });

  it("refuses an owner without a seller code", async () => {
    const id = await insertOrder("CREDIT_BLOCKED");
    await db().user.update({
      where: { id: users.patricia },
      data: { sellerCode: null },
    });

    expect((await forward(id)).status).toBe(403);
    await expectUnchanged(id);
  });

  it("refuses an owner who lost the customer", async () => {
    const id = await insertOrder("CREDIT_BLOCKED");
    await db().customer.update({
      where: { erpCode: "C0010" },
      data: { sellerCode: "Juliana Freitas" },
    });

    expect((await forward(id)).status).toBe(403);
    await expectUnchanged(id);
  });

  it("answers 404 to an unknown order", async () => {
    const response = await forward(unknownId);

    expect(response.status).toBe(404);
    expect(response.type).toBe("application/problem+json");
  });
});

describe("what may be forwarded", () => {
  const notForwardable = { type: problemType("order-not-forwardable") };

  it.each([
    {
      name: "an overdue title",
      arrange: () => {
        erp.addUnpaidTitle(100, "2026-12-03");
      },
      reasons: ["OVERDUE_RECEIVABLES"],
    },
    {
      name: "a blocked customer",
      arrange: () => {
        erp.setCustomerStatus("BLOQUEADO");
      },
      reasons: ["CUSTOMER_BLOCKED"],
    },
    {
      name: "an overdue title and the limit",
      arrange: () => {
        erp.setCreditLimit(1_000);
        erp.addUnpaidTitle(100, "2026-12-03");
      },
      reasons: ["OVERDUE_RECEIVABLES", "CREDIT_LIMIT"],
    },
  ])("refuses a draft blocked for $name", async ({ arrange, reasons }) => {
    arrange();
    const id = await insertOrder();
    const blocked = await submit(id);
    expect(blocked.body).toMatchObject({ reasons });

    const response = await forward(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject(notForwardable);
    expect(await read(id)).toMatchObject({ status: "DRAFT", path: [] });
  });

  it.each([
    "DRAFT",
    "SENDING",
    "SENT",
    "SEND_ERROR",
    "AWAITING_FINANCE",
    "APPROVED",
    "REJECTED",
  ] as const)("refuses an order in %s", async (status) => {
    const id = await insertOrder(status);

    const response = await forward(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject(notForwardable);
    expect(await read(id)).toMatchObject({ status, path: [] });
  });

  it("forwards once when two requests arrive at the same time", async () => {
    const id = await insertOrder("CREDIT_BLOCKED");

    const responses = await Promise.all([forward(id), forward(id)]);

    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    expect(
      responses.find((response) => response.status === 409)?.body,
    ).toMatchObject(notForwardable);
    expect((await read(id)).path).toEqual(["CREDIT_BLOCKED>AWAITING_FINANCE"]);
  });
});

const notAwaitingFinance = {
  type: problemType("order-not-awaiting-finance"),
};

async function expectWaiting(id: string) {
  expect(await read(id)).toMatchObject({
    status: "AWAITING_FINANCE",
    path: [],
  });
}

describe("rejecting a waiting order", () => {
  it.each([
    { user: "finance", role: "FINANCE" },
    { user: "manager", role: "MANAGER" },
  ] as const)(
    "is recorded by $role with the reason the seller reads",
    async ({ user, role }) => {
      const id = await insertOrder("AWAITING_FINANCE");
      sign(user, role);
      advance(60_000);

      const response = await reject(id, { reason: `  ${reason}\n ` });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: "REJECTED" });
      expect(erp.calls).toEqual([]);
      const stored = await read(id);
      expect(stored).toMatchObject({
        status: "REJECTED",
        updatedAt: at,
        path: ["AWAITING_FINANCE>REJECTED"],
      });
      expect(stored.changes[0]).toMatchObject({
        changedByUserId: users[user],
        changedAt: at,
        note: reason,
      });

      sign("patricia", "SELLER");
      const detail = await request(server()).get(`/orders/${id}`).expect(200);
      expect(detail.body).toMatchObject({
        status: "REJECTED",
        history: [{ note: reason }],
      });
    },
  );

  it("works without the order delivery", async () => {
    const id = await insertOrder("AWAITING_FINANCE");
    sign("finance", "FINANCE");
    const withoutDelivery = createOrdersService(
      createOrdersRepository(db()),
      () => at,
      noOrderImports,
    );

    await request(server(withoutDelivery))
      .post(`/orders/${id}/reject`)
      .send({ reason })
      .expect(200);
  });

  it.each([
    {
      name: "9 characters after trimming",
      body: { reason: ` ${"a".repeat(9)} ` },
    },
    { name: "501 characters", body: { reason: "a".repeat(501) } },
    { name: "no reason", body: {} },
    { name: "a NUL character", body: { reason: "acordo vencido\u0000" } },
    { name: "an extra key", body: { reason, totalCents: 1 } },
  ])("refuses $name", async ({ body }) => {
    const id = await insertOrder("AWAITING_FINANCE");
    sign("finance", "FINANCE");

    const response = await reject(id, body);

    expect(response.status).toBe(400);
    await expectWaiting(id);
  });

  it("refuses an id that is not a UUID", async () => {
    sign("finance", "FINANCE");

    expect((await reject("not-a-uuid")).status).toBe(400);
  });

  it.each([10, 500])("accepts %i characters", async (length) => {
    const id = await insertOrder("AWAITING_FINANCE");
    sign("finance", "FINANCE");

    const response = await reject(id, { reason: "a".repeat(length) });

    expect(response.status).toBe(200);
    expect((await read(id)).changes[0]?.note).toBe("a".repeat(length));
  });

  it.each([
    { name: "no session", user: undefined, role: undefined, status: 401 },
    { name: "the owner", user: "patricia", role: "SELLER", status: 403 },
    { name: "another seller", user: "juliana", role: "SELLER", status: 403 },
    { name: "an admin", user: "admin", role: "ADMIN", status: 403 },
  ] as const)(
    "answers $status to $name, even with an invalid request",
    async ({ user, role, status }) => {
      const id = await insertOrder("AWAITING_FINANCE");
      if (user === undefined || role === undefined) session = undefined;
      else sign(user, role);

      expect((await reject(id)).status).toBe(status);
      expect((await reject("not-a-uuid", {})).status).toBe(status);
      await expectWaiting(id);
    },
  );

  it("answers 404 to an unknown order", async () => {
    sign("finance", "FINANCE");

    const response = await reject(unknownId);

    expect(response.status).toBe(404);
    expect(response.type).toBe("application/problem+json");
  });

  it.each([
    "DRAFT",
    "SENDING",
    "SENT",
    "SEND_ERROR",
    "CREDIT_BLOCKED",
    "APPROVED",
    "REJECTED",
  ] as const)("refuses an order in %s", async (status) => {
    const id = await insertOrder(status);
    sign("finance", "FINANCE");

    const response = await reject(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject(notAwaitingFinance);
    expect(await read(id)).toMatchObject({ status, path: [] });
  });

  it("rejects once", async () => {
    const id = await insertOrder("AWAITING_FINANCE");
    sign("finance", "FINANCE");

    const responses = await Promise.all([reject(id), reject(id)]);
    const later = await reject(id);

    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    expect(later.body).toMatchObject(notAwaitingFinance);
    expect((await read(id)).path).toEqual(["AWAITING_FINANCE>REJECTED"]);
  });

  it("keeps the order waiting when the history cannot be stored", async () => {
    const id = await insertOrder("AWAITING_FINANCE");
    sign("finance", "FINANCE");

    await failingStatus(db(), ["REJECTED"], async () => {
      const response = await reject(id);

      expect(response.status).toBe(500);
      expect(response.text).not.toContain("synthetic");
    });
    await expectWaiting(id);
  });

  it("is final: no approval, submission, retry or forward afterwards", async () => {
    const id = await insertOrder("AWAITING_FINANCE");
    sign("finance", "FINANCE");
    expect((await reject(id)).status).toBe(200);
    const approval = await approve(id);
    sign("patricia", "SELLER");

    const responses = [await submit(id), await retry(id), await forward(id)];

    expect(responses.map((response) => response.status)).toEqual([
      409, 409, 409,
    ]);
    expect(approval.status).toBe(409);
    expect(approval.body).toMatchObject(notAwaitingFinance);
    expect(erp.calls).toEqual([]);
    expect((await read(id)).path).toEqual(["AWAITING_FINANCE>REJECTED"]);
  });
});

const authorizedBy = "Diretoria – fulano";

/** A limit-only block, forwarded; the finance user is signed in after it. */
async function awaitingFinance() {
  const id = await blockedByLimit();
  expect((await forward(id)).status).toBe(200);
  advance(60_000);
  sign("finance", "FINANCE");
  return id;
}

/** The order is still waiting, with no new history entry and no ERP post. */
async function expectNotApproved(id: string) {
  expect(await read(id)).toMatchObject({
    status: "AWAITING_FINANCE",
    erpOrderNumber: null,
  });
  expect((await read(id)).path.at(-1)).toBe("CREDIT_BLOCKED>AWAITING_FINANCE");
  expect(erp.postCount()).toBe(0);
}

/** Holds the next ERP order request open until `release`. */
function heldPost() {
  const arrived = gate();
  const released = gate();
  erp.posts.push(async (accept) => {
    arrived.open();
    await released.opened;
    return accept();
  });
  return { arrived: arrived.opened, release: released.open };
}

describe("finance queue approval ceiling figures", () => {
  it("reports the limit and distinguishes 15% from 32% over the limit", async () => {
    await db().customer.update({
      where: { erpCode: "C0010" },
      data: { creditLimitCents: 10_000_000 },
    });
    const transit = await insertOrder("SENDING");
    await db().order.update({
      where: { id: transit },
      data: { totalCents: 5_500_000 },
    });

    async function queueOrder(totalCents: number) {
      const id = await insertOrder("AWAITING_FINANCE");
      await db().order.update({ where: { id }, data: { totalCents } });
      await db().orderStatusChange.create({
        data: {
          orderId: id,
          fromStatus: "CREDIT_BLOCKED",
          toStatus: "AWAITING_FINANCE",
          changedByUserId: users.patricia,
          changedAt: start,
          note: justification,
        },
      });
      return id;
    }

    const within = await queueOrder(6_000_000);
    const over = await queueOrder(7_700_000);
    sign("finance", "FINANCE");
    const response = await request(server()).get("/finance-queue");

    expect(response.status).toBe(200);
    expect(response.body.orders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: within,
          creditLimitCents: 10_000_000,
          totalCents: 6_000_000,
          availableCents: 4_500_000,
          exceedsCents: 1_500_000,
          exceedsBasisPoints: 1500,
          withinApprovalCeiling: true,
        }),
        expect.objectContaining({
          id: over,
          creditLimitCents: 10_000_000,
          totalCents: 7_700_000,
          availableCents: 4_500_000,
          exceedsCents: 3_200_000,
          exceedsBasisPoints: 3200,
          withinApprovalCeiling: false,
        }),
      ]),
    );
    expect(erp.calls).toHaveLength(0);
  });
});
describe("enforcing the approval ceiling", () => {
  async function prepare(creditLimitCents: number, totalCents: number) {
    const id = await awaitingFinance();
    await db().customer.update({
      where: { erpCode: "C0010" },
      data: { creditLimitCents },
    });
    await db().order.update({ where: { id }, data: { totalCents } });
    erp.setCreditLimit(creditLimitCents);
    erp.calls.length = 0;
    return id;
  }

  it("approves an order exactly 20% over the limit", async () => {
    const id = await prepare(10_000, 12_000);
    const response = await approve(id);

    expect(response.status).toBe(200);
    expect(response.body.status).toBe("SENT");
    expect(erp.postCount()).toBe(1);
  });

  it.each([
    {
      creditLimitCents: 10_000,
      totalCents: 12_001,
      exceedsCents: 2_001,
      exceedsBasisPoints: 2_001,
    },
    {
      creditLimitCents: 0,
      totalCents: 3_780,
      exceedsCents: 3_780,
      exceedsBasisPoints: null,
    },
  ])(
    "rejects a ceiling conflict with limit $creditLimitCents before reading the ERP",
    async (figures) => {
      const id = await prepare(figures.creditLimitCents, figures.totalCents);
      const before = await read(id);

      const response = await approve(id);

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        type: problemType("order-over-approval-ceiling"),
        ...figures,
      });
      expect(await read(id)).toEqual(before);
      expect(erp.calls).toHaveLength(0);

      expect((await reject(id)).status).toBe(200);
      expect((await read(id)).status).toBe("REJECTED");
    },
  );

  it("rechecks the ceiling when another order enters transit during the ERP read", async () => {
    const id = await prepare(10_000, 11_500);
    const before = await read(id);
    let inserted = false;
    erp.holdTitles(async () => {
      if (inserted) return;
      await db().order.create({
        data: {
          customerCode: "C0010",
          createdByUserId: users.patricia,
          sellerCode: "Patrícia Lins",
          status: "SENDING",
          totalCents: 1_000,
        },
      });
      inserted = true;
    });

    const response = await approve(id);
    erp.holdTitles(() => Promise.resolve());

    expect(inserted).toBe(true);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      type: problemType("order-over-approval-ceiling"),
      creditLimitCents: 10_000,
      totalCents: 11_500,
      exceedsCents: 2_500,
      exceedsBasisPoints: 2_500,
    });
    expect(await read(id)).toEqual(before);
    expect(erp.postCount()).toBe(0);
  });
});
describe("approving a waiting order", () => {
  it("sends it once and records who approved and who authorized", async () => {
    const id = await awaitingFinance();

    const response = await approve(id, {
      authorizedBy: `  ${authorizedBy} `,
    });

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
      totalCents: 3_780,
    });
    expect(stored.path.slice(2)).toEqual([
      "AWAITING_FINANCE>APPROVED",
      "APPROVED>SENDING",
      "SENDING>SENT",
    ]);
    expect(
      stored.changes.slice(2).map((change) => ({
        user: change.changedByUserId,
        at: change.changedAt,
        note: change.note,
      })),
    ).toEqual([
      { user: users.finance, at, note: authorizedBy },
      { user: users.finance, at, note: null },
      { user: users.finance, at, note: null },
    ]);

    sign("patricia", "SELLER");
    const detail = await request(server()).get(`/orders/${id}`).expect(200);
    expect(detail.body).toMatchObject({
      history: [
        {},
        {},
        { toStatus: "APPROVED", changedBy: { role: "FINANCE" } },
        { toStatus: "SENDING", changedBy: { role: "FINANCE" } },
        { toStatus: "SENT", changedBy: { role: "FINANCE" } },
      ],
    });
  });

  it("lets a manager approve without a body", async () => {
    const id = await awaitingFinance();
    sign("manager", "MANAGER");

    const response = await approve(id);

    expect(response.status).toBe(200);
    expect((await read(id)).changes[2]).toMatchObject({
      toStatus: "APPROVED",
      changedByUserId: users.manager,
      note: null,
    });
  });
});

describe("who may approve, and with what", () => {
  it.each([
    { name: "no session", user: undefined, role: undefined, status: 401 },
    { name: "the owner", user: "patricia", role: "SELLER", status: 403 },
    { name: "another seller", user: "juliana", role: "SELLER", status: 403 },
    { name: "an admin", user: "admin", role: "ADMIN", status: 403 },
  ] as const)(
    "answers $status to $name, even with an invalid request",
    async ({ user, role, status }) => {
      const id = await awaitingFinance();
      const calls = erp.calls.length;
      if (user === undefined || role === undefined) session = undefined;
      else sign(user, role);

      expect((await approve(id)).status).toBe(status);
      expect((await approve("not-a-uuid", { totalCents: 1 })).status).toBe(
        status,
      );
      expect(erp.calls.length).toBe(calls);
      await expectNotApproved(id);
    },
  );

  it("never lets the creator approve, even as a manager now", async () => {
    const id = await awaitingFinance();
    const calls = erp.calls.length;
    sign("patricia", "MANAGER");

    expect((await approve(id)).status).toBe(403);
    expect(erp.calls.length).toBe(calls);
    await expectNotApproved(id);
  });

  it.each([
    { name: "121 characters", body: { authorizedBy: "a".repeat(121) } },
    { name: "an empty text", body: { authorizedBy: "" } },
    { name: "only spaces", body: { authorizedBy: "   " } },
    { name: "a number", body: { authorizedBy: 7 } },
    { name: "a NUL character", body: { authorizedBy: "fulano\u0000" } },
    { name: "a total", body: { totalCents: 1 } },
  ])("refuses $name", async ({ body }) => {
    const id = await awaitingFinance();

    expect((await approve(id, body)).status).toBe(400);
    await expectNotApproved(id);
  });

  it("refuses a body that is not JSON and an id that is not a UUID", async () => {
    const id = await awaitingFinance();

    await request(server())
      .post(`/orders/${id}/approve`)
      .set("Content-Type", "text/plain")
      .send(authorizedBy)
      .expect(415);
    expect((await approve("not-a-uuid")).status).toBe(400);
    await expectNotApproved(id);
  });

  it("accepts 120 characters", async () => {
    const id = await awaitingFinance();

    const response = await approve(id, { authorizedBy: "a".repeat(120) });

    expect(response.status).toBe(200);
    expect((await read(id)).changes[2]?.note).toBe("a".repeat(120));
  });

  it("answers 404 to an unknown order", async () => {
    sign("finance", "FINANCE");

    const response = await approve(unknownId);

    expect(response.status).toBe(404);
    expect(response.type).toBe("application/problem+json");
  });

  it.each([
    "DRAFT",
    "SENT",
    "SEND_ERROR",
    "CREDIT_BLOCKED",
    "APPROVED",
    "REJECTED",
  ] as const)("refuses an order in %s", async (status) => {
    const id = await insertOrder(status);
    sign("finance", "FINANCE");

    const response = await approve(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject(notAwaitingFinance);
    expect(erp.calls).toEqual([]);
    expect(await read(id)).toMatchObject({ status, path: [] });
  });

  it("says an order in SENDING is being sent", async () => {
    const id = await insertOrder("SENDING");
    sign("finance", "FINANCE");

    const response = await approve(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      type: problemType("order-being-sent"),
    });
    expect(erp.calls).toEqual([]);
  });
});

describe("the customer at the approval", () => {
  it.each([
    {
      name: "blocked",
      arrange: () => {
        erp.setCustomerStatus("BLOQUEADO");
      },
      reasons: ["CUSTOMER_BLOCKED"],
    },
    {
      name: "inactive",
      arrange: () => {
        erp.setCustomerStatus("INATIVO");
      },
      reasons: ["CUSTOMER_INACTIVE"],
    },
    {
      name: "overdue since yesterday",
      arrange: () => {
        erp.addUnpaidTitle(100, "2026-12-03");
      },
      reasons: ["OVERDUE_RECEIVABLES"],
    },
    {
      name: "gone from the ERP",
      arrange: () => {
        erp.failCustomerReads(404);
      },
      reasons: ["CUSTOMER_NOT_FOUND"],
    },
  ])("refuses a customer $name", async ({ arrange, reasons }) => {
    const id = await awaitingFinance();
    arrange();

    const response = await approve(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      type: problemType("customer-not-eligible"),
      reasons,
    });
    await expectNotApproved(id);
  });

  it("approves with a title due today and the limit still exceeded", async () => {
    const id = await awaitingFinance();
    erp.addUnpaidTitle(100, "2026-12-04");

    expect((await approve(id)).status).toBe(200);
  });
});

describe("a customer transferred after the order", () => {
  const transferred = {
    type: problemType("customer-not-eligible"),
    reasons: ["CUSTOMER_TRANSFERRED"],
  };
  const moveCustomer = () =>
    db().customer.update({
      where: { erpCode: "C0010" },
      data: { sellerCode: "Juliana Freitas" },
    });

  async function expectTransferred(id: string) {
    const response = await approve(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject(transferred);
    await expectNotApproved(id);
  }

  it.each([
    { name: "the customer left the portfolio", arrange: moveCustomer },
    {
      name: "the creator lost the seller code",
      arrange: () =>
        db().user.update({
          where: { id: users.patricia },
          data: { sellerCode: null },
        }),
    },
    {
      name: "the creator is no longer a seller",
      arrange: () =>
        db().user.update({
          where: { id: users.patricia },
          data: { role: "MANAGER" },
        }),
    },
  ])("is refused without the ERP when $name", async ({ arrange }) => {
    const id = await awaitingFinance();
    await arrange();
    const calls = erp.calls.length;

    await expectTransferred(id);
    expect(erp.calls.length).toBe(calls);
  });

  it("is refused before the titles when only the ERP moved it", async () => {
    const id = await awaitingFinance();
    erp.setCustomerSeller("Juliana Freitas");
    const calls = erp.calls.length;

    await expectTransferred(id);
    expect(erp.calls.slice(calls).map((call) => call.path)).toEqual([
      "/v1/clientes/C0010",
    ]);
  });

  it("is refused when it moves while the approval is being decided", async () => {
    const id = await awaitingFinance();
    erp.holdTitles(async () => {
      await moveCustomer();
    });

    await expectTransferred(id);
  });

  it("can still be rejected", async () => {
    const id = await awaitingFinance();
    await moveCustomer();

    expect((await reject(id)).status).toBe(200);
  });
});

describe("an approval that cannot go through", () => {
  it("changes nothing when the ERP cannot be read", async () => {
    const id = await awaitingFinance();
    erp.failCustomerReads(503);

    const response = await approve(id);

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ type: "about:blank" });
    await expectNotApproved(id);
  });

  it("answers 503 without the order delivery, while the rest works", async () => {
    const id = await awaitingFinance();
    const other = await insertOrder("CREDIT_BLOCKED");
    const calls = erp.calls.length;
    const withoutDelivery = createOrdersService(
      createOrdersRepository(db()),
      () => at,
      noOrderImports,
    );
    const call = (path: string) => request(server(withoutDelivery)).post(path);

    const response = await call(`/orders/${id}/approve`);

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ type: "about:blank" });
    await expectNotApproved(id);
    await call(`/orders/${id}/reject`).send({ reason }).expect(200);
    sign("patricia", "SELLER");
    await call(`/orders/${other}/forward`).send({ justification }).expect(200);
    expect(erp.calls.length).toBe(calls);
  });

  it.each(["APPROVED", "SENDING"] as const)(
    "rolls everything back when the %s entry cannot be stored",
    async (status) => {
      const id = await awaitingFinance();

      await failingStatus(db(), [status], async () => {
        const response = await approve(id);

        expect(response.status).toBe(500);
        expect(response.text).not.toContain("synthetic");
      });
      await expectNotApproved(id);
    },
  );

  it("leaves a failed send to the owner, who retries with the same key", async () => {
    const id = await awaitingFinance();
    erp.posts.push(() => upstreamProblem(503));

    const response = await approve(id);

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      type: problemType("order-send-failed"),
    });
    const stored = await read(id);
    expect(stored.path.slice(2)).toEqual([
      "AWAITING_FINANCE>APPROVED",
      "APPROVED>SENDING",
      "SENDING>SEND_ERROR",
    ]);
    expect(stored.changes.at(-1)?.changedByUserId).toBe(users.finance);
    expect((await approve(id)).body).toMatchObject(notAwaitingFinance);

    advance(30_000);
    sign("patricia", "SELLER");
    const retried = await retry(id);

    expect(retried.status).toBe(200);
    expect(erp.postCalls().map((call) => call.idempotencyKey)).toEqual([
      id,
      id,
    ]);
  });
});

describe("deciding once", () => {
  it("sends once when two approvals arrive at the same time", async () => {
    const id = await awaitingFinance();
    const bothChecked = gate();
    let reads = 0;
    erp.holdTitles(async () => {
      reads += 1;
      if (reads === 2) bothChecked.open();
      await bothChecked.opened;
    });
    const post = heldPost();

    const clicks = [approve(id), approve(id)];
    const loser = await Promise.race(clicks);
    post.release();
    const responses = await Promise.all(clicks);

    expect(loser.body).toMatchObject({ type: problemType("order-being-sent") });
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    expect(erp.postCount()).toBe(1);
    expect(
      (await read(id)).path.filter((step) => step.endsWith(">APPROVED")),
    ).toHaveLength(1);
  }, 20_000);

  it("refuses a later second click without the ERP", async () => {
    const id = await awaitingFinance();
    expect((await approve(id)).status).toBe(200);
    const calls = erp.calls.length;

    const again = await approve(id);

    expect(again.status).toBe(409);
    expect(again.body).toMatchObject(notAwaitingFinance);
    expect(erp.calls.length).toBe(calls);
  });

  it("lets a rejection win over an approval still checking", async () => {
    const id = await awaitingFinance();
    const reading = gate();
    const rejected = gate();
    erp.holdTitles(async () => {
      reading.open();
      await rejected.opened;
    });

    const approval = approve(id);
    await Promise.race([reading.opened, approval]);
    const rejection = await reject(id);
    rejected.open();

    expect(rejection.status).toBe(200);
    expect((await approval).body).toMatchObject(notAwaitingFinance);
    expect(erp.postCount()).toBe(0);
    expect((await read(id)).path.slice(2)).toEqual([
      "AWAITING_FINANCE>REJECTED",
    ]);
  });

  it("does not approve a newly forwarded revision using the previous credit decision", async () => {
    const id = await awaitingFinance();
    await db().customer.update({
      where: { erpCode: "C0010" },
      data: { creditLimitCents: 3_500 },
    });
    const reading = gate();
    const release = gate();
    erp.holdTitles(async () => {
      erp.holdTitles(() => Promise.resolve());
      reading.open();
      await release.opened;
    });

    const oldApproval = approve(id);
    let versionBeforeDecision: Awaited<ReturnType<typeof read>>;
    try {
      await Promise.race([reading.opened, oldApproval]);
      expect((await reject(id)).status).toBe(200);

      sign("patricia", "SELLER");
      expect(
        (await request(server()).post(`/orders/${id}/back-to-draft`)).status,
      ).toBe(200);
      const edit = await request(server())
        .put(`/orders/${id}/items`)
        .send({
          items: [{ productCode: "P00012", quantity: 3 }],
        });
      expect(edit.status).toBe(200);
      expect(edit.body.totalCents).toBe(5_670);
      expect((await submit(id)).body).toMatchObject({
        reasons: ["CREDIT_LIMIT"],
      });
      expect((await forward(id)).status).toBe(200);
      versionBeforeDecision = await read(id);
    } finally {
      sign("finance", "FINANCE");
      release.open();
    }

    const refused = await oldApproval;
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject(notAwaitingFinance);
    expect(await read(id)).toEqual(versionBeforeDecision);
    expect(erp.postCount()).toBe(0);

    const fresh = await approve(id);
    expect(fresh.status).toBe(409);
    expect(fresh.body.type).toBe(problemType("order-over-approval-ceiling"));
  });
  it("refuses a rejection once the approval is being sent", async () => {
    const id = await awaitingFinance();
    const post = heldPost();

    const approval = approve(id);
    await Promise.race([post.arrived, approval]);
    const rejection = await reject(id);
    post.release();

    expect(rejection.body).toMatchObject(notAwaitingFinance);
    expect((await approval).status).toBe(200);
    expect((await read(id)).path.slice(2)).toEqual([
      "AWAITING_FINANCE>APPROVED",
      "APPROVED>SENDING",
      "SENDING>SENT",
    ]);
  });
});

describe("approvals and submissions of one customer", () => {
  it("commits only after another decision of the customer ends", async () => {
    const id = await awaitingFinance();
    const locked = gate();
    const released = gate();
    const other = db().$transaction(
      async (transaction) => {
        await transaction.$queryRaw`
          SELECT erp_code FROM customers WHERE erp_code = 'C0010'
          FOR NO KEY UPDATE`;
        locked.open();
        await released.opened;
      },
      { timeout: 10_000 },
    );
    await locked.opened;
    let settled = false;

    const approval = approve(id).then((response) => {
      settled = true;
      return response;
    });
    await new Promise((resolve) => setTimeout(resolve, 750));
    const whileLocked = { settled, status: (await read(id)).status };
    released.open();
    await other;

    expect(whileLocked).toEqual({
      settled: false,
      status: "AWAITING_FINANCE",
    });
    expect((await approval).status).toBe(200);
  }, 20_000);

  it("counts an order being sent after approval in a new submission", async () => {
    const id = await awaitingFinance();
    // Room for one order of 3 780, not for two.
    erp.setCreditLimit(5_000);
    const next = await insertOrder();
    const post = heldPost();

    const approval = approve(id);
    await Promise.race([post.arrived, approval]);
    expect(erp.postCount()).toBe(1);
    sign("patricia", "SELLER");
    const blocked = await submit(next);
    post.release();

    expect(blocked.body).toMatchObject({
      reasons: ["CREDIT_LIMIT"],
      credit: { availableCents: 1_220 },
    });
    expect((await approval).status).toBe(200);
  }, 20_000);
});

describe("an ERP that disagrees with an approved order", () => {
  it("keeps the ERP price and says the values changed", async () => {
    const id = await awaitingFinance();
    erp.setPrice(1_940);

    const response = await approve(id);

    expect(response.body).toEqual({
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: true,
    });
    const stored = await read(id);
    expect(stored).toMatchObject({ totalCents: 3_880, prices: [1_940] });
    expect(stored.changes.at(-1)?.note).toBe(
      "O ERP aplicou preços diferentes dos do portal; os valores do pedido foram atualizados.",
    );
  });

  it("returns a refused order to the seller, who can start over", async () => {
    const id = await awaitingFinance();
    erp.posts.push(() =>
      upstreamProblem(422, {
        erros: [{ campo: "itens.0.produto", mensagem: "produto inativo" }],
      }),
    );

    const refused = await approve(id);

    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({
      type: problemType("order-refused-by-erp"),
      productCodes: ["P00012"],
    });
    const returned = await read(id);
    expect(returned.status).toBe("DRAFT");
    expect(returned.path.slice(2)).toEqual([
      "AWAITING_FINANCE>APPROVED",
      "APPROVED>SENDING",
      "SENDING>DRAFT",
    ]);
    expect(returned.changes.at(-1)).toMatchObject({
      changedByUserId: users.finance,
      changedAt: at,
      note: "O ERP recusou o produto P00012.",
    });

    sign("patricia", "SELLER");
    expect((await submit(id)).status).toBe(409);
    expect((await forward(id)).status).toBe(200);
    sign("finance", "FINANCE");
    const calls = erp.calls.length;

    const approved = await approve(id);

    expect(approved.status).toBe(200);
    const orderCalls = erp.calls
      .slice(calls)
      .filter((call) => call.path === "/v1/pedidos");
    // 35.2: the refusal created nothing, so the approval posts at once.
    expect(orderCalls.map((call) => call.method)).toEqual(["POST"]);
    expect(
      (JSON.parse(orderCalls[0]?.body ?? "{}") as SentBody).referenciaPortal,
    ).toBe(id);
  });

  // 35.2: a send that ended without an answer may have created the order.
  it("searches the ERP before sending an approval again once a send has failed", async () => {
    const id = await awaitingFinance();
    const firstSending = at;
    erp.posts.push(() => upstreamProblem(503));
    expect((await approve(id)).status).toBe(503);
    advance(30_000);
    sign("patricia", "SELLER");
    erp.posts.push(() =>
      upstreamProblem(422, {
        erros: [{ campo: "itens.0.produto", mensagem: "produto inativo" }],
      }),
    );
    expect((await retry(id)).status).toBe(422);
    expect((await submit(id)).status).toBe(409);
    expect((await forward(id)).status).toBe(200);
    advance(60 * 60 * 1000);
    sign("finance", "FINANCE");
    const calls = erp.calls.length;

    const approved = await approve(id);

    expect(approved.status).toBe(200);
    expect(
      erp.calls
        .slice(calls)
        .filter((call) => call.path === "/v1/pedidos")
        .map((call) => call.method),
    ).toEqual(["GET", "POST"]);
    // 35.1: after the 503, on the retry and on this approval, the search
    // starts 10 minutes before the first entry into SENDING.
    const anchor = new Date(firstSending.getTime() - 10 * 60 * 1000);
    expect(anchors).toEqual([anchor, anchor, anchor]);
    expect((await read(id)).path.slice(2)).toEqual([
      "AWAITING_FINANCE>APPROVED",
      "APPROVED>SENDING",
      "SENDING>SEND_ERROR",
      "SEND_ERROR>SENDING",
      "SENDING>DRAFT",
      "DRAFT>CREDIT_BLOCKED",
      "CREDIT_BLOCKED>AWAITING_FINANCE",
      "AWAITING_FINANCE>APPROVED",
      "APPROVED>SENDING",
      "SENDING>SENT",
    ]);
  });
});
