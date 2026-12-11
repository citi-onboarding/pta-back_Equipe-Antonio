import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  fakeErp,
  gate,
  upstreamProblem,
} from "../../tests/support/fake-orders-erp.js";
import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { hashPassword } from "../shared/security/password.js";
import { createApp } from "./create-app.js";

const password = "synthetic-order-journey-password-7f3a";
const customerCode = "C0010";
const productCode = "P00012";
const problemType = (name: string) =>
  `https://node-boilerplate.dev/problems/${name}`;

let postgres: TestPostgres | undefined;
let database: Database;
let erp: ReturnType<typeof fakeErp>;
let app: ReturnType<typeof createApp>;
let sellerId: string;
let sellerToken: string;
let financeToken: string;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const path = (id: string, action = "") =>
  `/api/v1/orders/${id}${action === "" ? "" : `/${action}`}`;

async function signIn(email: string): Promise<string> {
  const response = await request(app)
    .post("/api/v1/auth/login")
    .send({ email, password })
    .expect(200);
  return (response.body as { token: string }).token;
}

async function draft(quantity = 1): Promise<string> {
  const created = await request(app)
    .post("/api/v1/orders")
    .set(auth(sellerToken))
    .send({ customerCode })
    .expect(201);
  const id = (created.body as { id: string }).id;
  await request(app)
    .put(path(id, "items"))
    .set(auth(sellerToken))
    .send({ items: [{ productCode, quantity }] })
    .expect(200);
  return id;
}

async function blocked(): Promise<string> {
  const id = await draft();
  const response = await request(app)
    .post(path(id, "submit"))
    .set(auth(sellerToken))
    .expect(409);
  expect(response.body).toMatchObject({
    type: problemType("order-submit-blocked"),
  });
  return id;
}

async function forwarded(): Promise<string> {
  const id = await blocked();
  await request(app)
    .post(path(id, "forward"))
    .set(auth(sellerToken))
    .send({ justification: "Approved by seller for finance review." })
    .expect(200);
  return id;
}

function buildApp() {
  if (!postgres) throw new Error("Test PostgreSQL is not available.");
  return createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      LOG_LEVEL: "silent",
      ERP_ORDER_WRITES: "on",
      ERP_API_URL: "https://erp.synthetic.test",
      ERP_API_KEY: "synthetic-erp-key",
      ORDER_PRICE_QUOTE_SECRET: "synthetic-test-secret-for-order-quotes",
    }),
    orderSubmission: { fetch: erp.transport },
  });
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
}, 120_000);

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  await database.$executeRawUnsafe(
    "TRUNCATE order_status_changes, order_items, orders, receivables, customers, products, sessions, login_attempts, users CASCADE",
  );
  const passwordHash = await hashPassword(password);
  sellerId = (
    await database.user.create({
      data: {
        email: "seller-order-journey@example.com",
        passwordHash,
        role: "SELLER",
        sellerCode: "Patrícia Lins",
      },
    })
  ).id;
  await database.user.create({
    data: {
      email: "finance-order-journey@example.com",
      passwordHash,
      role: "FINANCE",
    },
  });
  await database.customer.create({
    data: {
      erpCode: customerCode,
      companyName: "Synthetic customer",
      cnpj: "00000000000191",
      city: "Recife",
      state: "PE",
      segment: "Construtoras",
      creditLimitCents: 1_000,
      sellerCode: "Patrícia Lins",
      registeredOn: new Date("2026-10-01T00:00:00Z"),
      status: "ATIVO",
      erpUpdatedAt: new Date("2026-12-01T00:00:00Z"),
    },
  });
  await database.product.create({
    data: {
      erpCode: productCode,
      description: "Synthetic cable",
      category: "Cabos",
      unit: "UN",
      listPriceCents: 1_150,
      active: true,
      erpUpdatedAt: new Date("2026-12-01T00:00:00Z"),
    },
  });
  erp = fakeErp();
  erp.setCreditLimit(1_000);
  erp.setPrice(1_150);
  app = buildApp();
  sellerToken = await signIn("seller-order-journey@example.com");
  financeToken = await signIn("finance-order-journey@example.com");
});

describe("S3-38 order lifecycle through the application", () => {
  it("blocks both seller clicks, then sends exactly one order after two finance approvals", async () => {
    const id = await draft();
    const bothReadTitles = gate();
    let reads = 0;
    erp.holdTitles(async () => {
      reads += 1;
      if (reads === 2) bothReadTitles.open();
      await bothReadTitles.opened;
    });
    const submissions = [
      request(app)
        .post(path(id, "submit"))
        .set(auth(sellerToken))
        .then((r) => r),
      request(app)
        .post(path(id, "submit"))
        .set(auth(sellerToken))
        .then((r) => r),
    ];
    const blockedResponses = await Promise.all(submissions);
    erp.holdTitles(() => Promise.resolve());

    expect(blockedResponses.map((r) => r.status)).toEqual([409, 409]);
    expect(blockedResponses.map((r) => r.body.type)).toEqual([
      problemType("order-submit-blocked"),
      problemType("order-submit-blocked"),
    ]);
    expect(erp.postCount()).toBe(0);
    await request(app)
      .post(path(id, "forward"))
      .set(auth(sellerToken))
      .send({ justification: "Seller requests finance approval." })
      .expect(200);
    const queue = await request(app)
      .get("/api/v1/finance-queue")
      .set(auth(financeToken))
      .expect(200);
    expect(queue.body.orders).toEqual([
      expect.objectContaining({ id, totalCents: 1_150, exceedsCents: 150 }),
    ]);
    const releasePost = gate();
    erp.posts.push(async (accept) => {
      await releasePost.opened;
      return accept();
    });
    const approvals = [
      request(app)
        .post(path(id, "approve"))
        .set(auth(financeToken))
        .then((r) => r),
      request(app)
        .post(path(id, "approve"))
        .set(auth(financeToken))
        .then((r) => r),
    ];
    const first = await Promise.race(approvals);
    releasePost.open();
    const decisions = await Promise.all(approvals);
    expect(first.status).toBe(409);
    expect(decisions.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(erp.postCalls()).toEqual([
      expect.objectContaining({ idempotencyKey: id }),
    ]);
    const stored = await database.order.findUniqueOrThrow({
      where: { id },
      include: { statusChanges: { orderBy: { id: "asc" } } },
    });
    expect(stored.status).toBe("SENT");
    expect(stored.erpOrderNumber).toBe(70_001);
    expect(stored.statusChanges.map((change) => change.toStatus)).toEqual([
      "DRAFT",
      "CREDIT_BLOCKED",
      "AWAITING_FINANCE",
      "APPROVED",
      "SENDING",
      "SENT",
    ]);
    const sellerView = await request(app)
      .get(path(id))
      .set(auth(sellerToken))
      .expect(200);
    expect(sellerView.body).toMatchObject({
      status: "SENT",
      erpOrderNumber: 70_001,
      history: expect.arrayContaining([
        expect.objectContaining({
          toStatus: "APPROVED",
          changedBy: expect.objectContaining({ role: "FINANCE" }),
        }),
        expect.objectContaining({ toStatus: "SENT" }),
      ]),
    });
  }, 30_000);

  it("returns a credit block to draft, edits it, and approves the new review", async () => {
    const id = await draft(2);
    await request(app)
      .post(path(id, "submit"))
      .set(auth(sellerToken))
      .expect(409);
    await request(app)
      .post(path(id, "back-to-draft"))
      .set(auth(sellerToken))
      .expect(200, { status: "DRAFT" });
    await request(app)
      .put(path(id, "items"))
      .set(auth(sellerToken))
      .send({ items: [{ productCode, quantity: 1 }] })
      .expect(200);
    await request(app)
      .post(path(id, "submit"))
      .set(auth(sellerToken))
      .expect(409);
    await request(app)
      .post(path(id, "forward"))
      .set(auth(sellerToken))
      .send({ justification: "Revised order requests approval." })
      .expect(200);
    await request(app)
      .post(path(id, "approve"))
      .set(auth(financeToken))
      .expect(200);

    const stored = await database.order.findUniqueOrThrow({
      where: { id },
      include: { statusChanges: { orderBy: { id: "asc" } } },
    });
    expect(stored.totalCents).toBe(1_150);
    expect(stored.status).toBe("SENT");
    expect(stored.statusChanges.map((change) => change.toStatus)).toEqual([
      "DRAFT",
      "CREDIT_BLOCKED",
      "DRAFT",
      "CREDIT_BLOCKED",
      "AWAITING_FINANCE",
      "APPROVED",
      "SENDING",
      "SENT",
    ]);
    expect(erp.postCount()).toBe(1);
  });

  it("refuses a finance approval above the 20% ceiling without sending", async () => {
    const id = await draft(2);
    await request(app)
      .post(path(id, "submit"))
      .set(auth(sellerToken))
      .expect(409);
    await request(app)
      .post(path(id, "forward"))
      .set(auth(sellerToken))
      .send({ justification: "Large order requests finance approval." })
      .expect(200);
    const before = await database.order.findUniqueOrThrow({
      where: { id },
      include: { statusChanges: true },
    });

    const response = await request(app)
      .post(path(id, "approve"))
      .set(auth(financeToken));

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      type: problemType("order-over-approval-ceiling"),
      creditLimitCents: 1_000,
      totalCents: 2_300,
      exceedsCents: 1_300,
    });
    const after = await database.order.findUniqueOrThrow({
      where: { id },
      include: { statusChanges: true },
    });
    expect(after.status).toBe("AWAITING_FINANCE");
    expect(after).toEqual(before);
    expect(erp.postCount()).toBe(0);
  });

  it("adopts a stale SENDING order already in the ERP without a new POST", async () => {
    const id = await draft();
    const old = new Date(Date.now() - 180_000);
    await database.order.update({
      where: { id },
      data: { status: "SENDING", updatedAt: old },
    });
    await database.orderStatusChange.create({
      data: {
        orderId: id,
        fromStatus: "DRAFT",
        toStatus: "SENDING",
        changedByUserId: sellerId,
        changedAt: old,
      },
    });
    erp.create(id, {
      cliente: customerCode,
      itens: [{ produto: productCode, quantidade: 1 }],
      referenciaPortal: id,
    });
    const before = await database.order.findUniqueOrThrow({
      where: { id },
      include: { statusChanges: true },
    });
    const returned = await request(app)
      .post(path(id, "back-to-draft"))
      .set(auth(sellerToken));
    expect(returned.status).toBe(409);
    expect(returned.body).toMatchObject({ type: problemType("order-in-erp") });
    expect(
      await database.order.findUniqueOrThrow({
        where: { id },
        include: { statusChanges: true },
      }),
    ).toEqual(before);
    expect(erp.postCount()).toBe(0);

    const retried = await request(app)
      .post(path(id, "retry"))
      .set(auth(sellerToken));
    expect(retried.status).toBe(200);
    expect(retried.body).toMatchObject({
      status: "SENT",
      erpOrderNumber: 70_001,
    });
    expect(erp.postCount()).toBe(0);
    expect(
      (await database.order.findUniqueOrThrow({ where: { id } })).status,
    ).toBe("SENT");
  });

  it("makes one POST when the ERP responds 429 with Retry-After", async () => {
    erp.setCreditLimit(5_000);
    await database.customer.update({
      where: { erpCode: customerCode },
      data: { creditLimitCents: 5_000 },
    });
    const id = await draft();
    erp.posts.push(() => upstreamProblem(429, {}, { "Retry-After": "3600" }));

    const response = await request(app)
      .post(path(id, "submit"))
      .set(auth(sellerToken));

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      type: problemType("order-send-failed"),
    });
    expect(erp.postCount()).toBe(1);
    expect(
      (await database.order.findUniqueOrThrow({ where: { id } })).status,
    ).toBe("SEND_ERROR");
  });

  it("S3-38-A4 gives both concurrent credit blocks the same decision", async () => {
    const id = await draft();
    const bothReadTitles = gate();
    let reads = 0;
    erp.holdTitles(async () => {
      reads += 1;
      if (reads === 2) bothReadTitles.open();
      await bothReadTitles.opened;
    });
    const responses = await Promise.all([
      request(app)
        .post(path(id, "submit"))
        .set(auth(sellerToken))
        .then((r) => r),
      request(app)
        .post(path(id, "submit"))
        .set(auth(sellerToken))
        .then((r) => r),
    ]);
    expect(responses.map((response) => response.status)).toEqual([409, 409]);
    for (const response of responses) {
      expect(response.body).toMatchObject({
        type: problemType("order-submit-blocked"),
        reasons: ["CREDIT_LIMIT"],
        credit: {
          availableCents: 1_000,
          totalCents: 1_150,
          exceedsCents: 150,
        },
      });
    }
    expect(erp.postCount()).toBe(0);
    await expect(
      database.orderStatusChange.count({
        where: { orderId: id, toStatus: "CREDIT_BLOCKED" },
      }),
    ).resolves.toBe(1);
  }, 30_000);

  it("S3-38-A1 reads all 160 covered titles within the deadline", async () => {
    erp.setCreditLimit(5_000);
    await database.customer.update({
      where: { erpCode: customerCode },
      data: { creditLimitCents: 5_000 },
    });
    for (let index = 0; index < 160; index += 1) {
      erp.addUnpaidTitle(1, "2027-01-01");
    }
    const id = await draft();
    const response = await request(app)
      .post(path(id, "submit"))
      .set(auth(sellerToken));
    expect(
      erp.calls.filter((call) => call.path === "/v1/titulos"),
    ).toHaveLength(4);
    expect(response.status).toBe(200);
    expect(erp.postCount()).toBe(1);
  });

  it("S3-38-A1 counts the fourth page in the credit decision", async () => {
    erp.setCreditLimit(1_300);
    await database.customer.update({
      where: { erpCode: customerCode },
      data: { creditLimitCents: 1_300 },
    });
    for (let index = 0; index < 160; index += 1) {
      erp.addUnpaidTitle(1, "2027-01-01");
    }
    const id = await draft();

    const response = await request(app)
      .post(path(id, "submit"))
      .set(auth(sellerToken))
      .expect(409);

    expect(response.body).toMatchObject({
      type: problemType("order-submit-blocked"),
      reasons: ["CREDIT_LIMIT"],
      credit: {
        availableCents: 1_140,
        totalCents: 1_150,
        exceedsCents: 10,
      },
    });
    expect(
      erp.calls.filter((call) => call.path === "/v1/titulos"),
    ).toHaveLength(4);
    expect(erp.postCount()).toBe(0);
  });

  it("S3-38-A1 returns a clear Portuguese 503 after the ERP read deadline", async () => {
    const id = await draft();
    erp.hangCustomerReads();

    const response = await request(app)
      .post(path(id, "submit"))
      .set(auth(sellerToken))
      .expect(503);

    expect(response.body).toMatchObject({
      detail: "O envio do pedido está temporariamente indisponível.",
    });
    expect(erp.postCount()).toBe(0);
    expect(
      (await database.order.findUniqueOrThrow({ where: { id } })).status,
    ).toBe("DRAFT");
  }, 30_000);

  it("S3-38-A3 waits for the ERP Retry-After before a manual retry", async () => {
    erp.setCreditLimit(5_000);
    await database.customer.update({
      where: { erpCode: customerCode },
      data: { creditLimitCents: 5_000 },
    });
    const id = await draft();
    erp.posts.push(() => upstreamProblem(429, {}, { "Retry-After": "3600" }));
    await request(app)
      .post(path(id, "submit"))
      .set(auth(sellerToken))
      .expect(503);
    // 31 seconds later, past the portal's own 30-second wait.
    await database.order.update({
      where: { id },
      data: { updatedAt: new Date(Date.now() - 31_000) },
    });
    const stored = () =>
      database.order.findUniqueOrThrow({
        where: { id },
        include: { statusChanges: { orderBy: { id: "asc" } } },
      });
    const failed = await stored();
    const calls = erp.calls.length;

    // Another instance of the API reads the wait from the database.
    for (const instance of [app, buildApp()]) {
      const retry = await request(instance)
        .post(path(id, "retry"))
        .set(auth(sellerToken));

      expect(retry.status).toBe(409);
      expect(retry.body).toMatchObject({
        type: problemType("order-being-sent"),
        detail: "Aguarde cerca de 60 minutos para tentar de novo.",
      });
      const seconds = Number(retry.headers["retry-after"]);
      expect(seconds).toBeGreaterThan(3_500);
      expect(seconds).toBeLessThanOrEqual(3_600);
    }
    expect(erp.calls).toHaveLength(calls);
    expect(erp.postCount()).toBe(1);
    expect(await stored()).toEqual(failed);
  });

  it.each(["FINANCE", "MANAGER"] as const)(
    "S3-38-A2 refuses an own-order rejection after the creator gains %s",
    async (role) => {
      const id = await forwarded();
      const nonWaitingId = await draft();
      const before = await database.order.findUniqueOrThrow({
        where: { id },
        include: { statusChanges: true },
      });
      await database.user.update({
        where: { id: sellerId },
        data: { role },
      });
      const erpCallsBefore = erp.calls.length;

      const response = await request(app)
        .post(path(id, "reject"))
        .set(auth(sellerToken))
        .send({ reason: "Synthetic reason for rejection." });

      expect(response.status).toBe(403);
      expect(
        await database.order.findUniqueOrThrow({
          where: { id },
          include: { statusChanges: true },
        }),
      ).toEqual(before);
      const nonWaiting = await request(app)
        .post(path(nonWaitingId, "reject"))
        .set(auth(sellerToken))
        .send({ reason: "Synthetic reason for rejection." });
      expect(nonWaiting.status).toBe(409);
      expect(erp.calls).toHaveLength(erpCallsBefore);
      expect(erp.postCount()).toBe(0);
    },
  );
});
