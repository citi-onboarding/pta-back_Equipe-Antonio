import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { noOrderImports } from "../../../tests/support/no-order-imports.js";
import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  fakeErp,
  gate,
  upstreamProblem,
} from "../../../tests/support/fake-orders-erp.js";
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
import { readWaitingFinanceOrders } from "./orders-approval.repository.js";
import { createOrdersDeliveryRepository } from "./orders-delivery.repository.js";
import { createOrdersRepository } from "./orders.repository.js";
import {
  createFinanceQueueRouter,
  createOrdersRouter,
} from "./orders.router.js";
import { createOrderSender } from "./orders.sender.js";
import { createOrdersService } from "./orders.service.js";

const start = new Date("2026-12-04T15:00:00Z");
const problemType = (name: string) =>
  `https://node-boilerplate.dev/problems/${name}`;
const emptyListing = () =>
  Response.json({
    dados: [],
    pagina: 1,
    tamanho: 50,
    total: 0,
    totalPaginas: 0,
  });
const checkedNote = "Conferido no ERP: o pedido não está lá.";
const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

let postgres: TestPostgres | undefined;
let database: Database;
let erp: ReturnType<typeof fakeErp>;
let at: Date;
let owner: string;
let other: string;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  erp = fakeErp();
  erp.setCustomerSeller("Seller A");
  at = start;
  await database.$executeRawUnsafe(
    "TRUNCATE order_status_changes, order_items, orders, receivables, customers, products, users CASCADE",
  );
  const makeSeller = (sellerCode: string, email: string) =>
    database.user.create({
      data: { sellerCode, email, passwordHash: "test", role: "SELLER" },
    });
  owner = (await makeSeller("Seller A", "owner@example.test")).id;
  other = (await makeSeller("Seller B", "other@example.test")).id;
  await database.customer.create({
    data: {
      erpCode: "C0010",
      companyName: "Synthetic customer",
      cnpj: "00000000000191",
      city: "Recife",
      state: "PE",
      segment: "Test",
      creditLimitCents: 1_000_000,
      sellerCode: "Seller A",
      status: "ATIVO",
      registeredOn: start,
      erpUpdatedAt: start,
    },
  });
  await database.product.createMany({
    data: [
      {
        erpCode: "P00012",
        description: "Synthetic product",
        category: "Test",
        unit: "UN",
        listPriceCents: 1_890,
        active: true,
        erpUpdatedAt: start,
      },
      {
        erpCode: "P00013",
        description: "Synthetic replacement",
        category: "Test",
        unit: "UN",
        listPriceCents: 3_850_000,
        active: true,
        erpUpdatedAt: start,
      },
    ],
  });
});

function advance(ms: number) {
  at = new Date(start.getTime() + ms);
}

function server({
  userId = owner,
  role = "SELLER",
  enabled = true,
}: {
  userId?: string;
  role?: Role;
  enabled?: boolean;
} = {}) {
  const now = () => at;
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "synthetic-key",
    fetch: erp.transport,
    now: () => at.getTime(),
    wait: () => Promise.resolve(),
  });
  const service = createOrdersService(
    createOrdersRepository(database),
    now,
    noOrderImports,
    enabled
      ? {
          erp: client,
          logger,
          quoteSecret: "synthetic-test-secret-for-order-quotes",
          sender: createOrderSender({
            erp: client,
            repository: createOrdersDeliveryRepository(database),
            logger,
            now,
          }),
        }
      : undefined,
  );
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.authenticatedUser = {
      id: userId,
      role,
      email: "synthetic@example.test",
    };
    next();
  });
  app.use("/orders", createOrdersRouter(service));
  app.use("/finance-queue", createFinanceQueueRouter(service));
  app.use(problemHandler);
  return app;
}

async function insertOrder(status: OrderStatus, totalCents = 1_890) {
  const { id } = await database.order.create({
    data: {
      status,
      totalCents,
      createdByUserId: owner,
      sellerCode: "Seller A",
      customerCode: "C0010",
      updatedAt: start,
      items: {
        create: {
          productCode: "P00012",
          quantity: 1,
          unitPriceCents: totalCents,
          needsReview: false,
        },
      },
    },
  });
  return id;
}

function read(id: string) {
  return database.order.findUniqueOrThrow({
    where: { id },
    include: { statusChanges: { orderBy: { id: "asc" } } },
  });
}

function back(id: string, options?: Parameters<typeof server>[0]) {
  return request(server(options))
    .post(`/orders/${id}/back-to-draft`)
    .then((response) => response);
}

describe("POST /orders/:id/back-to-draft", () => {
  it("audits a credit-blocked return, then allows the owner to edit and submit", async () => {
    erp.setCreditLimit(4_000_000);
    erp.setPrice(3_850_000);
    const id = await insertOrder("CREDIT_BLOCKED", 5_200_000);
    const app = server();

    const returned = await back(id);
    expect(returned.status).toBe(200);
    expect(returned.body).toEqual({ status: "DRAFT" });
    expect(erp.calls).toHaveLength(0);
    expect((await read(id)).statusChanges).toMatchObject([
      {
        fromStatus: "CREDIT_BLOCKED",
        toStatus: "DRAFT",
        changedAt: start,
        changedByUserId: owner,
        note: null,
      },
    ]);

    const edited = await request(app)
      .put(`/orders/${id}/items`)
      .send({ items: [{ productCode: "P00013", quantity: 1 }] });
    expect(edited.status).toBe(200);
    expect(edited.body.totalCents).toBe(3_850_000);
    expect((await request(app).post(`/orders/${id}/submit`)).body.status).toBe(
      "SENT",
    );
  });

  it("returns a rejected order with delivery off", async () => {
    const id = await insertOrder("REJECTED");
    expect((await back(id, { enabled: false })).status).toBe(200);
    expect((await read(id)).statusChanges).toMatchObject([
      {
        fromStatus: "REJECTED",
        toStatus: "DRAFT",
        changedByUserId: owner,
        note: null,
      },
    ]);
    expect(erp.calls).toHaveLength(0);
  });

  it("hides orders from other sellers and refuses deciders", async () => {
    const id = await insertOrder("CREDIT_BLOCKED");
    expect((await back(id, { userId: other })).status).toBe(404);
    expect((await back("99999999-9999-4999-8999-999999999999")).status).toBe(
      404,
    );
    expect((await back(id, { role: "MANAGER" })).status).toBe(403);
    expect((await back(id, { role: "FINANCE" })).status).toBe(403);
    expect(await read(id)).toMatchObject({
      status: "CREDIT_BLOCKED",
      statusChanges: [],
    });
    expect(erp.calls).toHaveLength(0);
  });

  it("lets the current seller recover a transferred delivery and keeps its creator", async () => {
    const id = await insertOrder("SEND_ERROR");
    advance(30_000);
    await database.customer.update({
      where: { erpCode: "C0010" },
      data: { sellerCode: "Seller B" },
    });

    // ADR-0036: the creator still reads the order, so the refusal is 403.
    expect((await back(id)).status).toBe(403);
    expect(erp.calls).toHaveLength(0);
    expect((await back(id, { userId: other })).status).toBe(200);
    expect(await read(id)).toMatchObject({
      createdByUserId: owner,
      status: "DRAFT",
      statusChanges: [
        {
          fromStatus: "SEND_ERROR",
          toStatus: "DRAFT",
          changedByUserId: other,
          changedAt: at,
          note: checkedNote,
        },
      ],
    });
  });

  it("refuses inconclusive ERP searches and permits a later confirmed absence", async () => {
    const id = await insertOrder("SEND_ERROR");
    advance(30_000);
    erp.listings.push(() =>
      Promise.reject(new DOMException("Synthetic timeout", "TimeoutError")),
    );

    const refused = await back(id);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      type: problemType("order-erp-presence-unknown"),
      detail: "Ainda não dá para saber se o pedido está no ERP.",
    });
    expect(await read(id)).toMatchObject({
      status: "SEND_ERROR",
      statusChanges: [],
    });
    expect((await back(id)).status).toBe(200);
    expect(erp.postCount()).toBe(0);
  });

  it.each([1, 2])(
    "refuses when the ERP lists %i matching orders",
    async (count) => {
      const id = await insertOrder("SEND_ERROR");
      advance(30_000);
      for (let index = 0; index < count; index++) {
        erp.create(`synthetic-${index}`, {
          cliente: "C0010",
          itens: [{ produto: "P00012", quantidade: 1 }],
          referenciaPortal: id,
        });
      }
      const refused = await back(id);
      expect(refused.status).toBe(409);
      expect(refused.body.type).toBe(problemType("order-in-erp"));
      expect(await read(id)).toMatchObject({
        status: "SEND_ERROR",
        statusChanges: [],
      });
      expect(erp.postCount()).toBe(0);
    },
  );

  it.each([
    [0, "30"],
    [29_999, "1"],
  ] as const)("waits after a failure at %i ms", async (age, retryAfter) => {
    const id = await insertOrder("SEND_ERROR");
    advance(age);
    const refused = await back(id);
    expect(refused.status).toBe(409);
    expect(refused.body.type).toBe(problemType("order-being-sent"));
    expect(refused.headers["retry-after"]).toBe(retryAfter);
    expect(erp.calls).toHaveLength(0);
  });

  // S3-38-A3: a return to draft cannot bypass the ERP's advertised wait.
  it("waits for the ERP Retry-After of a 429 before returning", async () => {
    erp.setCreditLimit(4_000_000);
    const id = await insertOrder("DRAFT");
    erp.posts.push(() => upstreamProblem(429, {}, { "Retry-After": "3600" }));
    expect((await request(server()).post(`/orders/${id}/submit`)).status).toBe(
      503,
    );
    const failed = await read(id);
    const calls = erp.calls.length;

    // `advance` sets the time since the failure.
    for (const [age, retryAfter] of [
      [31_000, "3569"],
      [3_599_999, "1"],
    ] as const) {
      advance(age);
      const refused = await back(id);
      expect(refused.status).toBe(409);
      expect(refused.body.type).toBe(problemType("order-being-sent"));
      expect(refused.headers["retry-after"]).toBe(retryAfter);
    }
    expect(erp.calls).toHaveLength(calls);
    expect(await read(id)).toEqual(failed);

    advance(3_600_000);
    expect((await back(id)).status).toBe(200);
    expect(
      erp.calls.slice(calls).map(({ method, path }) => [method, path]),
    ).toEqual([["GET", "/v1/pedidos"]]);
  });

  // S3-38-A3: the row lock repeats the ERP wait on its own, whatever the use
  // case checked before.
  it("refuses at the row lock a return before the ERP wait", async () => {
    const id = await insertOrder("SEND_ERROR");
    const deadline = new Date(start.getTime() + 3_600_000);
    await database.order.update({
      where: { id },
      data: { erpRetryNotBefore: deadline, updatedAt: start },
    });
    const failed = await read(id);
    const write = (changedAt: Date) =>
      createOrdersRepository(database).returnToDraft({
        orderId: id,
        changedByUserId: owner,
        changedAt,
        expectedStatus: "SEND_ERROR",
        expectedUpdatedAt: start,
        sellerCode: "Seller A",
        requireCreator: false,
        notes: { returned: checkedNote, takeover: null },
      });

    await expect(write(new Date(start.getTime() + 31_000))).resolves.toBe(
      "being_sent",
    );
    await expect(write(new Date(deadline.getTime() - 1))).resolves.toBe(
      "being_sent",
    );
    expect(await read(id)).toEqual(failed);

    await expect(write(deadline)).resolves.toBe("returned");
    expect(await read(id)).toMatchObject({
      status: "DRAFT",
      erpRetryNotBefore: null,
    });
  });

  it("waits until SENDING is stale and preserves reconciliation on submission", async () => {
    const id = await insertOrder("SENDING");
    advance(120_000);
    const refused = await back(id);
    expect(refused.status).toBe(409);
    expect(refused.body.type).toBe(problemType("order-being-sent"));
    expect(erp.calls).toHaveLength(0);

    advance(120_001);
    expect((await back(id)).status).toBe(200);
    expect((await read(id)).statusChanges).toMatchObject([
      {
        fromStatus: "SENDING",
        toStatus: "SEND_ERROR",
        changedByUserId: owner,
        note: "Registrado pelo sistema: o envio anterior ficou sem resposta e foi retomado.",
      },
      {
        fromStatus: "SEND_ERROR",
        toStatus: "DRAFT",
        changedByUserId: owner,
        note: checkedNote,
      },
    ]);
    erp.calls.length = 0;
    expect((await request(server()).post(`/orders/${id}/submit`)).status).toBe(
      200,
    );
    const deliveryCalls = erp.calls.filter(
      ({ path }) => path === "/v1/pedidos",
    );
    expect(deliveryCalls.map(({ method }) => method)).toEqual(["GET", "POST"]);
  });

  it("commits only one of two concurrent returns", async () => {
    const id = await insertOrder("SEND_ERROR");
    advance(30_000);
    const bothSearching = gate();
    let searches = 0;
    for (let index = 0; index < 2; index++) {
      erp.listings.push(async () => {
        if (++searches === 2) bothSearching.open();
        await bothSearching.opened;
        return emptyListing();
      });
    }

    const first = back(id);
    const second = back(id);
    const [one, two] = await Promise.all([first, second]);
    expect([one.status, two.status].sort()).toEqual([200, 409]);
    expect(await read(id)).toMatchObject({
      status: "DRAFT",
      statusChanges: [
        { fromStatus: "SEND_ERROR", toStatus: "DRAFT", note: checkedNote },
      ],
    });
    expect(erp.postCount()).toBe(0);
  });

  it("does not overwrite a retry claim after the return started searching", async () => {
    const id = await insertOrder("SEND_ERROR");
    advance(30_000);
    const searching = gate();
    const release = gate();
    erp.listings.push(async () => {
      searching.open();
      await release.opened;
      return emptyListing();
    });
    const returning = back(id);
    try {
      await Promise.race([
        searching.opened,
        returning.then((response) => {
          expect(response.status).toBe(200);
        }),
      ]);
      expect((await request(server()).post(`/orders/${id}/retry`)).status).toBe(
        200,
      );
    } finally {
      release.open();
    }

    const refused = await returning;
    expect(refused.status).toBe(409);
    const order = await read(id);
    expect(order.status).toBe("SENT");
    expect(order.statusChanges.map(({ toStatus }) => toStatus)).toEqual([
      "SENDING",
      "SENT",
    ]);
    expect(erp.postCount()).toBe(1);
  });

  it("releases credit in the detail and queue when a blocked customer's failed order returns", async () => {
    const id = await insertOrder("SEND_ERROR", 300_000);
    const sibling = await insertOrder("AWAITING_FINANCE", 850_000);
    await database.orderStatusChange.create({
      data: {
        orderId: sibling,
        fromStatus: "CREDIT_BLOCKED",
        toStatus: "AWAITING_FINANCE",
        changedByUserId: owner,
        changedAt: start,
        note: "Synthetic justification",
      },
    });
    await database.customer.update({
      where: { erpCode: "C0010" },
      data: { status: "BLOQUEADO" },
    });
    erp.setCustomerStatus("BLOQUEADO");
    advance(30_000);
    const finance = server({ role: "FINANCE", enabled: false });
    const detail = () => request(finance).get(`/orders/${sibling}`);
    const queue = () => request(finance).get("/finance-queue");
    expect((await detail()).body.credit.availableCents).toBe(700_000);
    expect((await queue()).body.orders[0].availableCents).toBe(700_000);

    expect((await back(id)).status).toBe(200);
    expect((await read(id)).statusChanges).toMatchObject([
      {
        fromStatus: "SEND_ERROR",
        toStatus: "DRAFT",
        changedByUserId: owner,
        note: checkedNote,
      },
    ]);
    expect((await detail()).body.credit.availableCents).toBe(1_000_000);
    expect((await queue()).body.orders[0].availableCents).toBe(1_000_000);
  });

  it("counts notices and the queue from the latest forwarding after a return and a new forwarding (59.4)", async () => {
    erp.setPrice(3_850_000);
    const finance = (
      await database.user.create({
        data: {
          sellerCode: null,
          email: "finance@example.test",
          passwordHash: "test",
          role: "FINANCE",
        },
      })
    ).id;
    const id = await insertOrder("DRAFT");
    const seller = () => request(server());
    const decider = () => request(server({ userId: finance, role: "FINANCE" }));
    const replaceWithReplacement = () =>
      seller()
        .put(`/orders/${id}/items`)
        .send({ items: [{ productCode: "P00013", quantity: 1 }] });

    expect((await replaceWithReplacement()).status).toBe(200);
    const submitBlocked = async () => {
      const submitted = await seller().post(`/orders/${id}/submit`);
      expect(submitted.body.reasons).toEqual(["CREDIT_LIMIT"]);
      expect((await read(id)).status).toBe("CREDIT_BLOCKED");
    };

    await submitBlocked();
    advance(60_000);
    const firstForwardedAt = at;
    expect(
      (
        await seller()
          .post(`/orders/${id}/forward`)
          .send({ justification: "primeira justificativa" })
      ).status,
    ).toBe(200);
    advance(120_000);
    expect(
      (
        await decider()
          .post(`/orders/${id}/reject`)
          .send({ reason: "Synthetic refusal reason" })
      ).status,
    ).toBe(200);
    expect((await back(id)).status).toBe(200);
    expect((await replaceWithReplacement()).status).toBe(200);
    await submitBlocked();
    advance(3 * 24 * 60 * 60 * 1000);
    const secondForwardedAt = at;
    expect(
      (
        await seller()
          .post(`/orders/${id}/forward`)
          .send({ justification: "segunda justificativa" })
      ).status,
    ).toBe(200);

    const waiting = await readWaitingFinanceOrders(database);
    expect(waiting.filter((entry) => entry.id === id)).toEqual([
      expect.objectContaining({ id, forwardedAt: secondForwardedAt }),
    ]);
    expect(secondForwardedAt).not.toEqual(firstForwardedAt);

    const queue = await decider().get("/finance-queue");
    expect(queue.status).toBe(200);
    expect(queue.body.orders).toEqual([
      expect.objectContaining({
        id,
        justification: "segunda justificativa",
        forwardedAt: secondForwardedAt.toISOString(),
      }),
    ]);
  });
});
