import express from "express";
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

import { noOrderImports } from "../../../tests/support/no-order-imports.js";
import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import type {
  CustomerStatus,
  OrderStatus,
  Role,
} from "../../shared/database/generated/enums.js";
import { fakeErp, gate } from "../../../tests/support/fake-orders-erp.js";
import { createErpClient } from "../../shared/erp/erp-client.js";
import { createOrdersDeliveryRepository } from "./orders-delivery.repository.js";
import { createOrderSender } from "./orders.sender.js";
import { problemHandler } from "../../shared/http/problem.js";
import { createOrdersRepository } from "./orders.repository.js";
import { createOrdersRouter } from "./orders.router.js";
import {
  createOrdersService,
  type OrderSubmissionDependencies,
} from "./orders.service.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let current: { id: string; role: Role } | undefined;
const logError = vi.fn();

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

function app(
  submission?: OrderSubmissionDependencies,
  now = () => new Date("2026-11-29T15:00:00Z"),
) {
  const server = express();
  server.use(express.json());
  server.use(
    (
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      Object.assign(req, { log: { error: logError } });
      res.locals.authenticatedUser =
        current === undefined
          ? undefined
          : { id: current.id, email: "u@example.com", role: current.role };
      next();
    },
  );
  server.use(
    "/orders",
    createOrdersRouter(
      createOrdersService(
        createOrdersRepository(db()),
        now,
        noOrderImports,
        submission,
      ),
    ),
  );
  server.use(problemHandler);
  return server;
}

const users = {} as Record<
  "patricia" | "juliana" | "noCode" | "manager" | "finance" | "admin",
  string
>;

async function insertUser(
  key: keyof typeof users,
  role: Role,
  sellerCode: string | null,
) {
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

async function insertCustomer(
  erpCode: string,
  sellerCode: string,
  status: CustomerStatus = "ATIVO",
  creditLimitCents = 2_000_000,
) {
  await db().customer.create({
    data: {
      erpCode,
      companyName: `Cliente ${erpCode}`,
      cnpj: "12.345.678/0001-90",
      city: "Recife",
      state: "PE",
      segment: "Construtoras",
      creditLimitCents,
      sellerCode,
      registeredOn: new Date("2026-10-01T00:00:00Z"),
      status,
      erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
    },
  });
}

let receivableSequence = 0;

async function insertReceivable(
  customerCode: string,
  dueOn: string,
  amountCents = 600_000,
) {
  receivableSequence += 1;
  await db().receivable.create({
    data: {
      erpNumber: 5000 + receivableSequence,
      customerCode,
      erpOrderNumber: 1,
      installment: "1/1",
      amountCents,
      issuedOn: new Date("2026-10-05T00:00:00Z"),
      dueOn: new Date(`${dueOn}T00:00:00Z`),
      paidOn: null,
      status: "EM_ABERTO",
      erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
    },
  });
}

async function orderCount() {
  return db().order.count();
}

function sign(key: keyof typeof users, role: Role) {
  current = { id: users[key], role };
}

beforeEach(async () => {
  logError.mockClear();
  await db().$executeRawUnsafe(
    "TRUNCATE order_status_changes, order_items, orders, receivables, customers, products, users CASCADE",
  );
  await insertUser("patricia", "SELLER", "Patrícia Lins");
  await insertUser("juliana", "SELLER", "Juliana Freitas");
  await insertUser("noCode", "SELLER", null);
  await insertUser("manager", "MANAGER", null);
  await insertUser("finance", "FINANCE", null);
  await insertUser("admin", "ADMIN", null);
  await insertCustomer("C0007", "Patrícia Lins");
  await insertCustomer("C0008", "Juliana Freitas");
  sign("patricia", "SELLER");
});

describe("POST /orders creating a draft", () => {
  it("stores the draft and its first status change, and answers 201", async () => {
    const response = await request(app())
      .post("/orders")
      .send({ customerCode: "C0007" });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      status: "DRAFT",
      items: [],
      totalCents: 0,
      customer: { code: "C0007", companyName: "Cliente C0007" },
      credit: { availableCents: 2_000_000, exceedsCents: 0 },
    });
    const stored = await db().order.findMany();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: response.body.id,
      customerCode: "C0007",
      createdByUserId: users.patricia,
      sellerCode: "Patrícia Lins",
      status: "DRAFT",
      totalCents: 0,
      erpOrderNumber: null,
    });
    const changes = await db().orderStatusChange.findMany();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      orderId: response.body.id,
      fromStatus: null,
      toStatus: "DRAFT",
      changedByUserId: users.patricia,
    });
    expect(changes[0]?.changedAt).toEqual(new Date("2026-11-29T15:00:00Z"));
  });

  it("creates two distinct drafts for two creations", async () => {
    const first = await request(app())
      .post("/orders")
      .send({ customerCode: "C0007" });
    const second = await request(app())
      .post("/orders")
      .send({ customerCode: "C0007" });

    expect(first.body.id).not.toBe(second.body.id);
    expect(await orderCount()).toBe(2);
  });

  it("answers a customer of another portfolio like an unknown one and writes nothing", async () => {
    const response = await request(app())
      .post("/orders")
      .send({ customerCode: "C0008" });
    const unknown = await request(app())
      .post("/orders")
      .send({ customerCode: "C9999" });

    expect(response.status).toBe(404);
    expect(response.body).toEqual(unknown.body);
    expect(await orderCount()).toBe(0);
    expect(await db().orderStatusChange.count()).toBe(0);
  });

  it("answers 403 for a seller without seller code and for other roles", async () => {
    sign("noCode", "SELLER");
    const noCode = await request(app())
      .post("/orders")
      .send({ customerCode: "C0007" });
    const noCodeUnknown = await request(app())
      .post("/orders")
      .send({ customerCode: "C9999" });
    expect([noCode.status, noCodeUnknown.status]).toEqual([403, 403]);

    for (const [key, role] of [
      ["manager", "MANAGER"],
      ["finance", "FINANCE"],
      ["admin", "ADMIN"],
    ] as const) {
      sign(key, role);
      const response = await request(app())
        .post("/orders")
        .send({ customerCode: "C0007" });
      expect(response.status).toBe(403);
    }
    expect(await orderCount()).toBe(0);
  });

  it("answers 404 for an unknown customer and 401 without a session", async () => {
    const unknown = await request(app())
      .post("/orders")
      .send({ customerCode: "C9999" });
    current = undefined;
    const anonymous = await request(app())
      .post("/orders")
      .send({ customerCode: "C0007" });

    expect(unknown.status).toBe(404);
    expect(anonymous.status).toBe(401);
    expect(await orderCount()).toBe(0);
  });

  it("answers 409 with the reasons and writes nothing for a customer that cannot order", async () => {
    await insertCustomer("C0101", "Patrícia Lins");
    await insertReceivable("C0101", "2026-11-17");
    await insertCustomer("C0102", "Patrícia Lins", "BLOQUEADO");
    await insertCustomer("C0103", "Patrícia Lins", "INATIVO");
    await insertCustomer("C0104", "Patrícia Lins", "BLOQUEADO");
    await insertReceivable("C0104", "2026-11-17");

    const cases = [
      ["C0101", ["OVERDUE_RECEIVABLES"]],
      ["C0102", ["CUSTOMER_BLOCKED"]],
      ["C0103", ["CUSTOMER_INACTIVE"]],
      ["C0104", ["OVERDUE_RECEIVABLES", "CUSTOMER_BLOCKED"]],
    ] as const;
    for (const [code, reasons] of cases) {
      const response = await request(app())
        .post("/orders")
        .send({ customerCode: code });
      expect(response.status).toBe(409);
      expect(response.body.reasons).toEqual(reasons);
      expect(response.body.type).toBe(
        "https://node-boilerplate.dev/problems/customer-not-eligible",
      );
    }
    expect(await orderCount()).toBe(0);
  });

  it("leaves no order behind when the first status change cannot be saved", async () => {
    await db().$executeRawUnsafe(`
      CREATE FUNCTION fail_status_change() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'blocked for the test'; END;
      $$ LANGUAGE plpgsql`);
    await db().$executeRawUnsafe(`
      CREATE TRIGGER fail_status_change BEFORE INSERT ON order_status_changes
      FOR EACH ROW EXECUTE FUNCTION fail_status_change()`);

    try {
      const response = await request(app())
        .post("/orders")
        .send({ customerCode: "C0007" });

      expect(response.status).toBe(500);
      expect(response.body.detail).toBe("An unexpected error occurred.");
      expect(await orderCount()).toBe(0);
    } finally {
      await db().$executeRawUnsafe(
        "DROP TRIGGER fail_status_change ON order_status_changes",
      );
      await db().$executeRawUnsafe("DROP FUNCTION fail_status_change()");
    }
  });
});

async function insertProduct(
  code: string,
  overrides: {
    description?: string;
    unit?: string;
    listPriceCents?: number;
    active?: boolean;
  } = {},
) {
  await db().product.create({
    data: {
      erpCode: code,
      description: `Produto ${code}`,
      category: "Cabos",
      unit: "UN",
      listPriceCents: 1890,
      active: true,
      erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      ...overrides,
    },
  });
}

async function insertOrder(
  key: keyof typeof users,
  customerCode: string,
  options: {
    status?: OrderStatus;
    totalCents?: number;
    items?: { productCode: string; quantity: number; unitPriceCents: number }[];
    createdAt?: Date;
    erpOrderNumber?: number;
  } = {},
) {
  const {
    status = "DRAFT",
    totalCents = 0,
    items = [],
    createdAt,
    erpOrderNumber,
  } = options;
  const stored = await db().order.create({
    data: {
      customerCode,
      createdByUserId: users[key],
      sellerCode: key === "juliana" ? "Juliana Freitas" : "Patrícia Lins",
      status,
      totalCents,
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(erpOrderNumber === undefined ? {} : { erpOrderNumber }),
      items: {
        create: items.map((item) => ({ ...item, needsReview: false })),
      },
    },
  });
  return stored.id;
}

const unknownId = "99999999-9999-4999-8999-999999999999";

const sent = {
  kind: "sent",
  erpOrderNumber: 70_001,
  valuesChanged: false,
} as const;

describe("POST /orders/:id/submit persistence", () => {
  const productCode = "P00012";
  const customerCode = "C0007";
  const changedAt = new Date("2026-11-29T15:00:00Z");
  const currentCustomer = {
    codigo: customerCode,
    razaoSocial: "Synthetic customer",
    cnpj: "00000000000191",
    cidade: "Recife",
    uf: "PE",
    segmento: "Commercial",
    limiteCreditoCentavos: 5_000,
    vendedor: "Patrícia Lins",
    dataCadastro: "2026-10-01",
    status: "ATIVO" as const,
    atualizadoEm: "2026-11-29T00:00:00Z",
  };
  const currentTitle = {
    numero: 1,
    cliente: customerCode,
    pedidoErp: 1,
    parcela: "1/1",
    valorCentavos: 1_000,
    emissao: "2026-10-01",
    vencimento: "2026-11-29",
    pagamento: null,
    status: "EM_ABERTO" as const,
    atualizadoEm: "2026-11-29T00:00:00Z",
  };

  async function setup(
    limit = currentCustomer.limiteCreditoCentavos,
    { totalCents = 1_890, now = () => changedAt } = {},
  ) {
    await insertProduct(productCode, { listPriceCents: totalCents });
    const id = await insertOrder("patricia", customerCode, {
      totalCents,
      items: [{ productCode, quantity: 1, unitPriceCents: totalCents }],
    });
    await db().orderStatusChange.create({
      data: {
        orderId: id,
        toStatus: "DRAFT",
        changedByUserId: users.patricia,
        changedAt: new Date("2026-11-28T15:00:00Z"),
      },
    });
    const getCustomer = vi
      .fn<OrderSubmissionDependencies["erp"]["getCustomer"]>()
      .mockResolvedValue({ ...currentCustomer, limiteCreditoCentavos: limit });
    const listCustomerReceivables = vi
      .fn<OrderSubmissionDependencies["erp"]["listCustomerReceivables"]>()
      .mockResolvedValue([currentTitle]);
    const send = vi
      .fn<OrderSubmissionDependencies["sender"]["send"]>()
      .mockResolvedValue(sent);
    const server = app(
      {
        quoteSecret: "synthetic-test-secret-for-order-quotes",
        erp: {
          getCustomer,
          listCustomerReceivables,
          findOrdersByReference: vi.fn(() =>
            Promise.resolve({ orders: [], pages: 1 }),
          ),
        },
        sender: { send },
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
      now,
    );
    const submit = (quote?: string, target = id, confirmPrices = true) => {
      const call = request(server).post(`/orders/${target}/submit`);
      return quote === undefined
        ? call
        : call.set("Order-Price-Quote", quote).send({ confirmPrices });
    };
    const read = () =>
      db().order.findUniqueOrThrow({
        where: { id },
        include: { items: true, statusChanges: { orderBy: { id: "asc" } } },
      });
    return {
      id,
      submit,
      read,
      send,
      getCustomer,
      listCustomerReceivables,
      server,
    };
  }

  it("accepts Maracatu using live ERP credit despite contrary local data", async () => {
    const { id, submit, read, send, getCustomer, listCustomerReceivables } =
      await setup(5_000_000, { totalCents: 1_243_000 });
    await db().customer.update({
      where: { erpCode: customerCode },
      data: { status: "BLOQUEADO", creditLimitCents: 0 },
    });
    await insertReceivable(customerCode, "2026-11-26", 8_000_000);
    listCustomerReceivables.mockResolvedValue([
      { ...currentTitle, valorCentavos: 3_000_000 },
    ]);
    send.mockImplementation(async () => {
      expect(await read()).toMatchObject({
        status: "SENDING",
        totalCents: 1_243_000,
        statusChanges: [
          { toStatus: "DRAFT" },
          { fromStatus: "DRAFT", toStatus: "SENDING" },
        ],
      });
      return sent;
    });

    await submit().expect(200, {
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    expect(getCustomer).toHaveBeenCalledOnce();
    expect(listCustomerReceivables).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledExactlyOnceWith(id, users.patricia);
  });

  it.each([
    { available: 2_500_000, total: 2_500_000, excess: 0 },
    { available: 2_500_000, total: 2_500_001, excess: 1 },
    { available: 2_500_000, total: 2_680_000, excess: 180_000 },
    { available: -10, total: 1_890, excess: 1_900 },
  ])(
    "applies the live boundary at $total with $available available",
    async ({ available, total, excess }) => {
      const { submit, read, send } = await setup(available + 1_000, {
        totalCents: total,
      });
      if (excess === 0) {
        await submit().expect(200, {
          status: "SENT",
          erpOrderNumber: 70_001,
          valuesChanged: false,
        });
        expect(send).toHaveBeenCalledOnce();
        return;
      }

      const credit = {
        availableCents: available,
        totalCents: total,
        exceedsCents: excess,
      };
      const blocked = await submit().expect(409);
      expect(blocked.body).toMatchObject({ reasons: ["CREDIT_LIMIT"], credit });
      const stored = await read();
      expect(stored.status).toBe("CREDIT_BLOCKED");
      expect(stored.statusChanges.map((entry) => entry.toStatus)).toEqual([
        "DRAFT",
        "CREDIT_BLOCKED",
      ]);
      // 27.13 (D47): system transitions store no note.
      expect(stored.statusChanges[1]?.note).toBeNull();
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each([
    { status: "INATIVO", reason: "CUSTOMER_INACTIVE" },
    { status: "BLOQUEADO", reason: "CUSTOMER_BLOCKED" },
    { status: "ATIVO", reason: "OVERDUE_RECEIVABLES" },
  ] as const)(
    // 27.2 (D30): a reason combined with the limit keeps DRAFT too.
    "keeps DRAFT for $reason, alone and combined with the limit",
    async ({ status, reason }) => {
      const { submit, read, send, getCustomer, listCustomerReceivables } =
        await setup();
      getCustomer.mockResolvedValue({ ...currentCustomer, status });
      if (status === "ATIVO") {
        listCustomerReceivables.mockResolvedValue([
          { ...currentTitle, vencimento: "2026-11-28" },
        ]);
      }
      const before = await read();
      const isolated = await submit().expect(409);
      expect(isolated.body).toMatchObject({ reasons: [reason] });
      expect(await read()).toEqual(before);

      getCustomer.mockResolvedValue({
        ...currentCustomer,
        status,
        limiteCreditoCentavos: 2_889,
      });
      const combined = await submit().expect(409);
      const reasons = [reason, "CREDIT_LIMIT"];
      const credit = {
        availableCents: 1_889,
        totalCents: 1_890,
        exceedsCents: 1,
      };
      expect(combined.body).toMatchObject({ reasons, credit });
      expect(await read()).toEqual(before);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("uses payment dates, the issuance window and the Recife midnight boundary", async () => {
    let at = new Date("2026-11-29T02:59:00Z");
    const { submit, read, send, listCustomerReceivables } = await setup(2_889, {
      now: () => at,
    });
    listCustomerReceivables.mockResolvedValue([
      { ...currentTitle, vencimento: "2026-11-28", status: "PAGO" },
      {
        ...currentTitle,
        numero: 2,
        vencimento: "2026-11-27",
        pagamento: "2026-11-27",
        status: "VENCIDO",
      },
      {
        ...currentTitle,
        numero: 3,
        vencimento: "2026-11-27",
        emissao: "2026-09-30",
      },
    ]);
    const credit = {
      availableCents: 1_889,
      totalCents: 1_890,
      exceedsCents: 1,
    };
    const beforeMidnight = await submit().expect(409);
    expect(beforeMidnight.body).toMatchObject({
      reasons: ["CREDIT_LIMIT"],
      credit,
    });
    expect((await read()).status).toBe("CREDIT_BLOCKED");

    const second = await insertOrder("patricia", customerCode, {
      totalCents: 1_890,
      items: [{ productCode, quantity: 1, unitPriceCents: 1_890 }],
    });
    at = new Date("2026-11-29T03:00:00Z");
    const blocked = await submit(undefined, second).expect(409);
    expect(blocked.body).toMatchObject({
      reasons: ["OVERDUE_RECEIVABLES", "CREDIT_LIMIT"],
      credit,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("commits the accepted prices and audit entry before handing off", async () => {
    const { id, submit, read, send, getCustomer, listCustomerReceivables } =
      await setup(2_940);
    await db().product.update({
      where: { erpCode: productCode },
      data: { listPriceCents: 1_940 },
    });
    const before = await read();
    const preview = await submit().expect(409);
    expect(preview.body).toMatchObject({ newTotalCents: 1_940 });
    expect(await read()).toEqual(before);
    expect(send).not.toHaveBeenCalled();

    let handedOff: Awaited<ReturnType<typeof read>> | undefined;
    send.mockImplementation(async () => {
      handedOff = await read();
      return sent;
    });
    const quote = preview.get("Order-Price-Quote");
    expect(quote).toEqual(expect.any(String));
    await submit(quote).expect(200, {
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    expect(handedOff).toMatchObject({
      status: "SENDING",
      totalCents: 1_940,
      items: [{ productCode, unitPriceCents: 1_940, quantity: 1 }],
      statusChanges: [
        before.statusChanges[0],
        {
          fromStatus: "DRAFT",
          toStatus: "SENDING",
          changedByUserId: users.patricia,
          changedAt,
        },
      ],
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(id, users.patricia);
    expect(getCustomer).toHaveBeenCalledTimes(2);
    expect(listCustomerReceivables).toHaveBeenCalledTimes(2);
  });

  // 27.2 (D30): the overdue title keeps DRAFT even with the limit passed.
  it("keeps DRAFT and records nothing when the limit comes with an overdue title", async () => {
    const { submit, read, send, listCustomerReceivables } = await setup(2_889);
    listCustomerReceivables.mockResolvedValue([
      { ...currentTitle, vencimento: "2026-11-28" },
    ]);
    const reasons = ["OVERDUE_RECEIVABLES", "CREDIT_LIMIT"];
    const credit = {
      availableCents: 1_889,
      totalCents: 1_890,
      exceedsCents: 1,
    };

    const before = await read();

    const response = await submit().expect(409);
    expect(response.body).toMatchObject({
      type: "https://node-boilerplate.dev/problems/order-submit-blocked",
      reasons,
      credit,
    });
    expect(await read()).toEqual(before);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    { status: "SENDING", limit: 5_000 },
    { status: "CREDIT_BLOCKED", limit: 2_900 },
  ])(
    "rolls back repricing and the $status transition when the audit write fails",
    async ({ limit }) => {
      const { submit, read, send } = await setup(limit);
      await db().product.update({
        where: { erpCode: productCode },
        data: { listPriceCents: 1_940 },
      });
      const before = await read();
      const preview = await submit().expect(409);
      const quote = preview.get("Order-Price-Quote");
      expect(quote).toEqual(expect.any(String));
      await db().$executeRaw`
      CREATE FUNCTION fail_submission_audit() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'synthetic audit insertion failure'; END;
      $$ LANGUAGE plpgsql`;
      try {
        await db().$executeRaw`
        CREATE TRIGGER fail_submission_audit BEFORE INSERT ON order_status_changes
        FOR EACH ROW EXECUTE FUNCTION fail_submission_audit()`;
        const response = await submit(quote).expect(500);
        expect(response.body.detail).toBe("An unexpected error occurred.");
        expect(await read()).toEqual(before);
        expect(send).not.toHaveBeenCalled();
      } finally {
        await db()
          .$executeRaw`DROP TRIGGER IF EXISTS fail_submission_audit ON order_status_changes`;
        await db().$executeRaw`DROP FUNCTION fail_submission_audit()`;
      }
    },
  );

  it("commits and hands off exactly once when two submits check the same draft", async () => {
    const { submit, read, send, listCustomerReceivables } = await setup();
    let release: () => void = vi.fn();
    const bothChecked = new Promise<void>((resolve) => {
      release = resolve;
    });
    listCustomerReceivables.mockImplementation(async () => {
      if (listCustomerReceivables.mock.calls.length === 2) release();
      await bothChecked;
      return [currentTitle];
    });

    const results = await Promise.all([submit(), submit()]);

    expect(results.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    expect(listCustomerReceivables).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledOnce();
    const committed = await read();
    expect(committed.statusChanges.map((entry) => entry.toStatus)).toEqual([
      "DRAFT",
      "SENDING",
    ]);
    const again = await submit().expect(409);
    expect(again.body).toMatchObject({
      type: "https://node-boilerplate.dev/problems/order-being-sent",
    });
    expect(listCustomerReceivables).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledOnce();
    expect(await read()).toEqual(committed);
  }, 15_000);

  it.each(["portfolio", "draft", "product"] as const)(
    "rejects a stale submission if the %s changes during ERP reads",
    async (change) => {
      const { id, submit, read, send, getCustomer, listCustomerReceivables } =
        await setup();
      listCustomerReceivables.mockImplementation(async () => {
        if (change === "portfolio") {
          await db().customer.update({
            where: { erpCode: customerCode },
            data: { sellerCode: "Juliana Freitas" },
          });
        } else if (change === "draft") {
          await createOrdersRepository(db()).replaceItems({
            orderId: id,
            items: [
              {
                productCode,
                quantity: 2,
                unitPriceCents: 1_890,
                needsReview: false,
              },
            ],
            totalCents: 3_780,
            changedAt,
          });
        } else {
          await db().product.update({
            where: { erpCode: productCode },
            data: { listPriceCents: 1_940 },
          });
        }
        return [currentTitle];
      });

      const response = await submit().expect(
        change === "portfolio" ? 403 : 409,
      );
      if (change !== "portfolio") {
        expect(response.body).toMatchObject({
          type: "https://node-boilerplate.dev/problems/order-submission-stale",
        });
      }
      expect(getCustomer).toHaveBeenCalledOnce();
      expect(listCustomerReceivables).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalled();
      const stored = await read();
      expect(stored.status).toBe("DRAFT");
      expect(stored.statusChanges).toHaveLength(1);
      expect(stored.totalCents).toBe(change === "draft" ? 3_780 : 1_890);
      if (change === "product") {
        listCustomerReceivables.mockResolvedValue([currentTitle]);
        const preview = await submit().expect(409);
        expect(preview.body).toMatchObject({
          type: "https://node-boilerplate.dev/problems/order-prices-changed",
          newTotalCents: 1_940,
        });
        expect(preview.get("Order-Price-Quote")).toEqual(expect.any(String));
        expect(getCustomer).toHaveBeenCalledTimes(2);
        expect(listCustomerReceivables).toHaveBeenCalledTimes(2);
        expect(send).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    { decision: "price preview", status: "ATIVO", initialPrice: 1_940 },
    { decision: "eligibility block", status: "INATIVO", initialPrice: 1_890 },
  ] as const)(
    "rejects a stale $decision after a concurrent product update",
    async ({ status, initialPrice }) => {
      const { submit, read, send, getCustomer, listCustomerReceivables } =
        await setup();
      getCustomer.mockResolvedValue({ ...currentCustomer, status });
      await db().product.update({
        where: { erpCode: productCode },
        data: { listPriceCents: initialPrice },
      });
      listCustomerReceivables.mockImplementationOnce(async () => {
        await db().product.update({
          where: { erpCode: productCode },
          data: { listPriceCents: 1_990 },
        });
        return [currentTitle];
      });
      const before = await read();

      const response = await submit().expect(409);
      expect(response.body).toMatchObject({
        type: "https://node-boilerplate.dev/problems/order-submission-stale",
      });
      expect(response.get("Order-Price-Quote")).toBeUndefined();
      expect(await read()).toEqual(before);
      expect(getCustomer).toHaveBeenCalledOnce();
      expect(listCustomerReceivables).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalled();
    },
  );

  // 27.13 (D47) with S2-08: the history never shows credit figures, also
  // to the creator after the customer moved to another portfolio.
  it("shows a CREDIT_BLOCKED order to readers without credit figures in the history", async () => {
    const { id, submit, server } = await setup(2_889);
    await submit().expect(409);

    sign("manager", "MANAGER");
    const listed = await request(server)
      .get("/orders")
      .query({ status: "CREDIT_BLOCKED" })
      .expect(200);
    expect(listed.body.orders).toEqual([
      expect.objectContaining({ id, status: "CREDIT_BLOCKED" }),
    ]);
    const managerView = await request(server).get(`/orders/${id}`).expect(200);
    expect(managerView.body.history).toEqual([
      expect.objectContaining({ fromStatus: null, toStatus: "DRAFT" }),
      expect.objectContaining({
        fromStatus: "DRAFT",
        toStatus: "CREDIT_BLOCKED",
        changedBy: { name: "Patrícia Lins", role: "SELLER" },
        note: null,
      }),
    ]);

    await db().customer.update({
      where: { erpCode: customerCode },
      data: { sellerCode: "Juliana Freitas" },
    });
    sign("patricia", "SELLER");
    const creatorView = await request(server).get(`/orders/${id}`).expect(200);
    expect(creatorView.body.credit).toBeNull();
    expect(creatorView.body.history[1].note).toBeNull();
    expect(JSON.stringify(creatorView.body)).not.toContain("availableCents");
  });

  describe("orders in transit (27.6)", () => {
    const fifteenThousand = 1_500_000;

    async function secondDraft(totalCents: number) {
      return insertOrder("patricia", customerCode, {
        totalCents,
        items: [{ productCode, quantity: 1, unitPriceCents: totalCents }],
      });
    }

    it("discounts an order already handed off from the next submission", async () => {
      const { submit, send } = await setup(2_501_000, {
        totalCents: fifteenThousand,
      });
      const second = await secondDraft(fifteenThousand);

      await submit().expect(200, {
        status: "SENT",
        erpOrderNumber: 70_001,
        valuesChanged: false,
      });
      const blocked = await submit(undefined, second).expect(409);
      expect(blocked.body).toMatchObject({
        reasons: ["CREDIT_LIMIT"],
        credit: {
          availableCents: 1_000_000,
          totalCents: fifteenThousand,
          exceedsCents: 500_000,
        },
      });
      expect(send).toHaveBeenCalledOnce();
    });

    // S3-38-A4: a second click that read the order as DRAFT and finds it
    // already booked by the first. The title read holds it there.
    describe("a submission overtaken by another one of the same order", () => {
      type Setup = Awaited<ReturnType<typeof setup>>;

      async function race(
        context: Setup,
        {
          winnerQuote,
          lateQuote,
          between = () => Promise.resolve(),
        }: {
          winnerQuote?: string | undefined;
          lateQuote?: string | undefined;
          between?: (id: string) => Promise<unknown>;
        } = {},
      ) {
        const reached = gate();
        const held = gate();
        context.listCustomerReceivables.mockImplementationOnce(async () => {
          reached.open();
          await held.opened;
          return [currentTitle];
        });
        const late = context.submit(lateQuote).then((response) => response);
        await reached.opened;
        const winner = await context.submit(winnerQuote);
        await between(context.id);
        const before = await context.read();
        held.open();
        const response = await late;
        expect(await context.read()).toEqual(before);
        expect(context.send).not.toHaveBeenCalled();
        return { winner, response };
      }

      const withoutRequestId = ({
        requestId: _requestId,
        ...body
      }: Record<string, unknown>) => body;

      it("answers the same credit block and records it once", async () => {
        const context = await setup(2_000);

        const { winner, response } = await race(context);

        expect([winner.status, response.status]).toEqual([409, 409]);
        expect(withoutRequestId(response.body)).toEqual(
          withoutRequestId(winner.body),
        );
        expect(response.body).toMatchObject({
          reasons: ["CREDIT_LIMIT"],
          credit: {
            availableCents: 1_000,
            totalCents: 1_890,
            exceedsCents: 890,
          },
        });
        expect((await context.read()).statusChanges).toMatchObject([
          { toStatus: "DRAFT" },
          { toStatus: "CREDIT_BLOCKED" },
        ]);
      });

      const lateReads = [
        {
          name: "reads enough credit",
          customer: { limiteCreditoCentavos: 5_000 },
        },
        {
          name: "reads a blocked customer",
          customer: { status: "BLOQUEADO" as const },
        },
      ];

      it.each(lateReads)(
        "answers order-not-draft when it $name",
        async ({ customer }) => {
          const context = await setup(2_000);
          context.getCustomer.mockResolvedValueOnce({
            ...currentCustomer,
            limiteCreditoCentavos: 2_000,
            ...customer,
          });

          const { response } = await race(context);

          expect(response.status).toBe(409);
          expect(response.body).toMatchObject({
            type: "https://node-boilerplate.dev/problems/order-not-draft",
          });
        },
      );

      const changes = [
        {
          name: "moved on to the finance queue",
          between: (id: string) =>
            db().order.update({
              where: { id },
              data: { status: "AWAITING_FINANCE" },
            }),
        },
        {
          name: "has another quantity",
          between: (id: string) =>
            db().orderItem.updateMany({
              where: { orderId: id },
              data: { quantity: 2 },
            }),
        },
        {
          name: "has a product with a new price",
          between: () =>
            db().product.update({
              where: { erpCode: productCode },
              data: { listPriceCents: 1_950 },
            }),
        },
        {
          name: "has a product that became inactive",
          between: () =>
            db().product.update({
              where: { erpCode: productCode },
              data: { active: false },
            }),
        },
      ];

      it.each(changes)(
        "answers order-not-draft when the order $name",
        async ({ between }) => {
          const { response } = await race(await setup(2_000), { between });

          expect(response.status).toBe(409);
          expect(response.body).toMatchObject({
            type: "https://node-boilerplate.dev/problems/order-not-draft",
          });
        },
      );

      it("answers 403 without figures when the seller lost the customer", async () => {
        const { response } = await race(await setup(2_000), {
          between: () => moveCustomer(customerCode, "Juliana Freitas"),
        });

        expect(response.status).toBe(403);
        expect(response.body).not.toHaveProperty("credit");
      });

      /** A draft stored at 1,940 whose list price is now 1,890. */
      async function repriced() {
        const context = await setup(2_000);
        await db().orderItem.updateMany({
          where: { orderId: context.id },
          data: { unitPriceCents: 1_940 },
        });
        await db().order.update({
          where: { id: context.id },
          data: { totalCents: 1_940 },
        });
        const preview = await context.submit().expect(409);
        return { context, preview };
      }

      // The double click that confirms a new price: the first one rewrites the
      // stored price and total, so the second compares with what it priced.
      it("answers the same credit block to two confirmations of a new price", async () => {
        const { context, preview } = await repriced();
        const quote = preview.get("Order-Price-Quote");

        const { winner, response } = await race(context, {
          winnerQuote: quote,
          lateQuote: quote,
        });

        expect([winner.status, response.status]).toEqual([409, 409]);
        expect(withoutRequestId(response.body)).toEqual(
          withoutRequestId(winner.body),
        );
        expect(response.body).toMatchObject({
          reasons: ["CREDIT_LIMIT"],
          credit: { totalCents: 1_890 },
        });
        expect((await context.read()).statusChanges).toMatchObject([
          { toStatus: "DRAFT" },
          { toStatus: "CREDIT_BLOCKED" },
        ]);
      });

      it("answers order-not-draft when it has not accepted the new price", async () => {
        const { context, preview } = await repriced();

        const { winner, response } = await race(context, {
          winnerQuote: preview.get("Order-Price-Quote"),
        });

        expect(winner.body).toMatchObject({ reasons: ["CREDIT_LIMIT"] });
        expect(response.body).toMatchObject({
          type: "https://node-boilerplate.dev/problems/order-not-draft",
        });
      });
    });

    it("lets exactly one of two submissions of the same customer pass at the same time", async () => {
      const { submit, send, listCustomerReceivables } = await setup(2_501_000, {
        totalCents: fifteenThousand,
      });
      const second = await secondDraft(fifteenThousand);
      let release: () => void = vi.fn();
      const bothRead = new Promise<void>((resolve) => {
        release = resolve;
      });
      // The ERP holds both answers, so both submissions reach the lock together.
      listCustomerReceivables.mockImplementation(async () => {
        if (listCustomerReceivables.mock.calls.length === 2) release();
        await bothRead;
        return [currentTitle];
      });

      const results = await Promise.all([submit(), submit(undefined, second)]);

      expect(results.map((response) => response.status).sort()).toEqual([
        200, 409,
      ]);
      expect(
        results.find((response) => response.status === 409)?.body,
      ).toMatchObject({
        reasons: ["CREDIT_LIMIT"],
        credit: { availableCents: 1_000_000 },
      });
      expect(listCustomerReceivables).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenCalledOnce();
    }, 15_000);

    it("does not count an order whose title was read, paid or not", async () => {
      const { submit, send, listCustomerReceivables } = await setup(1_002_890);
      await insertOrder("patricia", customerCode, {
        status: "SENT",
        totalCents: 1_000_000,
        erpOrderNumber: 77,
      });
      await insertOrder("patricia", customerCode, {
        status: "SENT",
        totalCents: 5_000,
        erpOrderNumber: 78,
      });
      listCustomerReceivables.mockResolvedValue([
        currentTitle,
        { ...currentTitle, numero: 2, pedidoErp: 77, valorCentavos: 1_000_000 },
        {
          ...currentTitle,
          numero: 3,
          pedidoErp: 78,
          valorCentavos: 5_000,
          pagamento: "2026-11-20",
          status: "PAGO",
        },
      ]);

      await submit().expect(200, {
        status: "SENT",
        erpOrderNumber: 70_001,
        valuesChanged: false,
      });
      expect(send).toHaveBeenCalledOnce();
    });

    it.each([
      { status: "SENDING", counted: true },
      { status: "SENT", counted: true },
      { status: "APPROVED", counted: true },
      { status: "SEND_ERROR", counted: true },
      { status: "DRAFT", counted: false },
      { status: "CREDIT_BLOCKED", counted: false },
      { status: "AWAITING_FINANCE", counted: false },
      { status: "REJECTED", counted: false },
    ] as const)(
      "counts another $status order of the customer: $counted",
      async ({ status, counted }) => {
        const { submit, send } = await setup(1_000 + 1_890 + 500);
        await insertOrder("patricia", customerCode, {
          status,
          totalCents: 1_000,
        });
        await insertOrder("juliana", "C0008", {
          status: "SENDING",
          totalCents: 1_000_000,
        });

        if (!counted) {
          await submit().expect(200, {
            status: "SENT",
            erpOrderNumber: 70_001,
            valuesChanged: false,
          });
          expect(send).toHaveBeenCalledOnce();
          return;
        }
        const blocked = await submit().expect(409);
        expect(blocked.body).toMatchObject({
          reasons: ["CREDIT_LIMIT"],
          credit: {
            availableCents: 1_390,
            totalCents: 1_890,
            exceedsCents: 500,
          },
        });
        expect(send).not.toHaveBeenCalled();
      },
    );

    it("discounts them in a block that records nothing", async () => {
      const { submit, read, send, listCustomerReceivables } =
        await setup(10_000);
      listCustomerReceivables.mockResolvedValue([
        { ...currentTitle, vencimento: "2026-11-28" },
      ]);
      await insertOrder("patricia", customerCode, {
        status: "SENDING",
        totalCents: 4_000,
      });
      const before = await read();

      const response = await submit().expect(409);
      expect(response.body).toMatchObject({
        reasons: ["OVERDUE_RECEIVABLES"],
        credit: { availableCents: 5_000, totalCents: 1_890, exceedsCents: 0 },
      });
      expect(await read()).toEqual(before);
      expect(send).not.toHaveBeenCalled();
    });
  });

  // 27.7 (D31): a sender failure stores SEND_ERROR and answers 503.
  it("stores SEND_ERROR and answers 503 when sender acknowledgement fails", async () => {
    const { id, submit, read, send, getCustomer, listCustomerReceivables } =
      await setup();
    const before = await read();
    send.mockRejectedValue(new Error("synthetic private sender failure"));

    const result = await submit().expect(503);
    expect(result.body).toMatchObject({
      type: "https://node-boilerplate.dev/problems/order-send-failed",
      status: 503,
    });
    expect(result.text).not.toContain("synthetic private sender failure");
    const stored = await read();
    expect(stored.items).toEqual(before.items);
    expect(stored.totalCents).toBe(before.totalCents);
    expect(stored.status).toBe("SEND_ERROR");
    expect(stored.statusChanges.map((entry) => entry.toStatus)).toEqual([
      "DRAFT",
      "SENDING",
      "SEND_ERROR",
    ]);
    expect(stored.statusChanges[2]).toMatchObject({
      fromStatus: "SENDING",
      changedByUserId: users.patricia,
      note: null,
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(id, users.patricia);
    expect(getCustomer).toHaveBeenCalledOnce();
    expect(listCustomerReceivables).toHaveBeenCalledOnce();
  });

  it("writes no false history when the sender changed the status before failing (27.7)", async () => {
    const { id, submit, read, send } = await setup();
    send.mockImplementation(async () => {
      await db().order.update({ where: { id }, data: { status: "SENT" } });
      throw new Error("synthetic private sender failure");
    });

    await submit().expect(503);
    const stored = await read();
    expect(stored.status).toBe("SENT");
    expect(stored.statusChanges.map((entry) => entry.toStatus)).toEqual([
      "DRAFT",
      "SENDING",
    ]);
  });

  it("keeps SENDING when SEND_ERROR cannot be stored (27.7)", async () => {
    const { submit, read, send } = await setup();
    send.mockRejectedValue(new Error("synthetic private sender failure"));
    await db().$executeRaw`
    CREATE FUNCTION fail_send_error_audit() RETURNS trigger AS $$
    BEGIN
      IF NEW.to_status = 'SEND_ERROR' THEN
        RAISE EXCEPTION 'synthetic audit insertion failure';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql`;
    try {
      await db().$executeRaw`
      CREATE TRIGGER fail_send_error_audit BEFORE INSERT ON order_status_changes
      FOR EACH ROW EXECUTE FUNCTION fail_send_error_audit()`;
      const result = await submit().expect(503);
      expect(result.text).not.toContain("synthetic");
      const stored = await read();
      expect(stored.status).toBe("SENDING");
      expect(stored.statusChanges.map((entry) => entry.toStatus)).toEqual([
        "DRAFT",
        "SENDING",
      ]);
    } finally {
      await db()
        .$executeRaw`DROP TRIGGER IF EXISTS fail_send_error_audit ON order_status_changes`;
      await db().$executeRaw`DROP FUNCTION fail_send_error_audit()`;
    }
  });

  it("keeps price consent bound to the exact quote, order and seller", async () => {
    const { id, submit, read, send, getCustomer, listCustomerReceivables } =
      await setup();
    const otherDraft = await insertOrder("patricia", customerCode, {
      totalCents: 1_890,
      items: [{ productCode, quantity: 1, unitPriceCents: 1_890 }],
    });
    const julianaDraft = await insertOrder("juliana", "C0008", {
      totalCents: 1_890,
      items: [{ productCode, quantity: 1, unitPriceCents: 1_890 }],
    });
    await db().product.update({
      where: { erpCode: productCode },
      data: { listPriceCents: 1_940 },
    });
    const before = await read();
    const preview = await submit().expect(409);
    const quote = preview.get("Order-Price-Quote");
    expect(quote).toEqual(expect.any(String));
    for (const call of [
      submit().send({ confirmPrices: true }),
      submit(quote, id, false),
      submit("stale-or-malformed", id),
    ]) {
      const retry = await call.expect(409);
      expect(retry.get("Order-Price-Quote")).toBe(quote);
    }
    const crossOrder = await submit(quote, otherDraft).expect(409);
    expect(crossOrder.get("Order-Price-Quote")).toEqual(expect.any(String));
    expect(crossOrder.get("Order-Price-Quote")).not.toBe(quote);

    sign("juliana", "SELLER");
    getCustomer.mockResolvedValueOnce({
      ...currentCustomer,
      codigo: "C0008",
      vendedor: "Juliana Freitas",
    });
    listCustomerReceivables.mockResolvedValueOnce([]);
    const crossSeller = await submit(quote, julianaDraft).expect(409);
    expect(crossSeller.get("Order-Price-Quote")).toEqual(expect.any(String));
    expect(crossSeller.get("Order-Price-Quote")).not.toBe(quote);
    sign("patricia", "SELLER");
    expect(await read()).toEqual(before);

    await db().product.update({
      where: { erpCode: productCode },
      data: { listPriceCents: 1_890 },
    });
    const reverted = await submit(quote).expect(409);
    expect(reverted.body).toMatchObject({ items: [], newTotalCents: 1_890 });
    const revertedQuote = reverted.get("Order-Price-Quote");
    expect(revertedQuote).toEqual(expect.any(String));
    expect(revertedQuote).not.toBe(quote);

    getCustomer.mockResolvedValue({
      ...currentCustomer,
      status: "INATIVO",
      limiteCreditoCentavos: 2_889,
    });
    const blocked = await submit(revertedQuote).expect(409);
    expect(blocked.body).toMatchObject({
      reasons: ["CUSTOMER_INACTIVE", "CREDIT_LIMIT"],
      credit: { availableCents: 1_889, totalCents: 1_890, exceedsCents: 1 },
    });
    // 27.2 (D30): a combined block keeps DRAFT.
    expect(await read()).toEqual(before);
    expect(send).not.toHaveBeenCalled();
  });

  it("returns an eligibility block before asking for price consent (27.3)", async () => {
    const { submit, read, send, getCustomer, listCustomerReceivables } =
      await setup();
    getCustomer.mockResolvedValue({ ...currentCustomer, status: "INATIVO" });
    await db().product.update({
      where: { erpCode: productCode },
      data: { listPriceCents: 1_940 },
    });
    const before = await read();

    const response = await submit().expect(409);
    expect(response.body).toMatchObject({
      type: "https://node-boilerplate.dev/problems/order-submit-blocked",
      reasons: ["CUSTOMER_INACTIVE"],
    });
    expect(response.get("Order-Price-Quote")).toBeUndefined();
    expect(await read()).toEqual(before);
    expect(getCustomer).toHaveBeenCalledOnce();
    expect(listCustomerReceivables).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it("returns a price preview before recording a credit block on the confirmed price", async () => {
    const { submit, read, send } = await setup(2_900);
    await db().product.update({
      where: { erpCode: productCode },
      data: { listPriceCents: 1_940 },
    });
    const before = await read();
    const preview = await submit().expect(409);
    expect(preview.body).toMatchObject({
      type: "https://node-boilerplate.dev/problems/order-prices-changed",
      newTotalCents: 1_940,
    });
    const quote = preview.get("Order-Price-Quote");
    expect(quote).toEqual(expect.any(String));
    expect(await read()).toEqual(before);

    const blocked = await submit(quote).expect(409);
    expect(blocked.body).toMatchObject({
      reasons: ["CREDIT_LIMIT"],
      credit: { availableCents: 1_900, totalCents: 1_940, exceedsCents: 40 },
    });
    expect(await read()).toMatchObject({
      status: "CREDIT_BLOCKED",
      totalCents: 1_940,
      items: [{ productCode, unitPriceCents: 1_940 }],
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("accepts the exact storage ceiling and refuses one cent above before any ERP read", async () => {
    const ceiling = 2_147_483_647;
    const { submit, read, send, getCustomer, listCustomerReceivables } =
      await setup(ceiling, { totalCents: ceiling - 1 });
    await insertProduct("P00031", { listPriceCents: 1 });
    const overflowId = await insertOrder("patricia", customerCode, {
      totalCents: ceiling,
      items: [
        { productCode, quantity: 1, unitPriceCents: ceiling - 1 },
        { productCode: "P00031", quantity: 1, unitPriceCents: 1 },
      ],
    });
    await db().product.update({
      where: { erpCode: productCode },
      data: { listPriceCents: ceiling },
    });
    const readOverflow = () =>
      db().order.findUniqueOrThrow({
        where: { id: overflowId },
        include: { items: true, statusChanges: true },
      });
    const before = await readOverflow();
    await submit(undefined, overflowId).expect(422);
    expect(await readOverflow()).toEqual(before);
    expect(getCustomer).not.toHaveBeenCalled();
    expect(listCustomerReceivables).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();

    listCustomerReceivables.mockResolvedValue([]);
    const preview = await submit().expect(409);
    expect(preview.body).toMatchObject({ newTotalCents: ceiling });
    const quote = preview.get("Order-Price-Quote");
    expect(quote).toEqual(expect.any(String));
    await submit(quote).expect(200, {
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    expect((await read()).totalCents).toBe(ceiling);
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("GET /orders/:id credit and return eligibility", () => {
  function withErp(
    erp: ReturnType<typeof fakeErp>,
    now = () => new Date("2026-12-04T15:00:00Z"),
  ) {
    const client = createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "synthetic-key",
      fetch: erp.transport,
      now: () => now().getTime(),
      wait: () => Promise.resolve(),
    });
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    return {
      logger,
      server: app(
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
        now,
      ),
    };
  }

  it("answers the item replacement with the same credit as the detail, counting orders in transit (59.2)", async () => {
    await insertProduct("P00012", { listPriceCents: 1000 });
    // In transit: sent, and no synchronized title carries its number yet.
    await insertOrder("patricia", "C0007", {
      status: "SENT",
      totalCents: 1000,
    });
    // An unpaid title issued before the receivables coverage: the detail,
    // the queue and the submission leave it out.
    await db().receivable.create({
      data: {
        erpNumber: 4999,
        customerCode: "C0007",
        erpOrderNumber: 2,
        installment: "1/1",
        amountCents: 300_000,
        issuedOn: new Date("2026-09-01T00:00:00Z"),
        dueOn: new Date("2026-12-20T00:00:00Z"),
        paidOn: null,
        status: "EM_ABERTO",
        erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      },
    });
    const id = await insertOrder("patricia", "C0007");
    const server = app();

    const put = await request(server)
      .put(`/orders/${id}/items`)
      .send({ items: [{ productCode: "P00012", quantity: 1 }] });
    const detail = await request(server).get(`/orders/${id}`);

    expect(put.status).toBe(200);
    expect(detail.status).toBe(200);
    expect(put.body.credit).toEqual({
      availableCents: detail.body.credit.availableCents,
      exceedsCents: detail.body.credit.exceedsCents,
    });
    expect(detail.body.credit.availableCents).toBe(2_000_000 - 1000);
  });

  describe("ERP reads of the detail, at most one per customer per minute (59.3)", () => {
    let clock = 0;
    const at = () => new Date(clock);
    const customerReads = (erp: ReturnType<typeof fakeErp>) =>
      erp.calls.filter(
        (call) => call.method === "GET" && call.path === "/v1/clientes/C0010",
      ).length;

    async function setup(erp: ReturnType<typeof fakeErp>) {
      clock = Date.parse("2026-12-04T15:00:00Z");
      const { server } = withErp(erp, at);
      await insertCustomer("C0010", "Patrícia Lins", "ATIVO", 9_000_000);
      await insertProduct("P00012", { listPriceCents: 1000 });
      const line = { productCode: "P00012", quantity: 1, unitPriceCents: 1000 };
      const first = await insertOrder("patricia", "C0010", {
        totalCents: 1000,
        items: [line],
      });
      const second = await insertOrder("patricia", "C0010", {
        totalCents: 1000,
        items: [line],
      });
      return { server, first, second };
    }

    it.each([
      { gapMs: 30_000, reads: 1 },
      { gapMs: 61_000, reads: 2 },
    ])(
      "reads the ERP customer $reads time(s) for two details $gapMs ms apart",
      async ({ gapMs, reads }) => {
        const erp = fakeErp();
        const { server, first, second } = await setup(erp);

        const one = await request(server).get(`/orders/${first}`);
        clock += gapMs;
        const two = await request(server).get(`/orders/${second}`);

        expect(one.body.credit.source).toBe("erp");
        expect(two.body.credit.source).toBe("erp");
        expect(customerReads(erp)).toBe(reads);
      },
    );

    it("keeps a failed ERP read for a minute and answers with the synced figures", async () => {
      const erp = fakeErp();
      erp.failCustomerReads(503);
      const { server, first, second } = await setup(erp);

      const one = await request(server).get(`/orders/${first}`);
      const afterFirst = customerReads(erp);
      clock += 30_000;
      const two = await request(server).get(`/orders/${second}`);

      expect(one.body.credit.source).toBe("synced");
      expect(two.body.credit.source).toBe("synced");
      expect(afterFirst).toBeGreaterThan(0);
      expect(customerReads(erp)).toBe(afterFirst);

      clock += 31_000;
      await request(server).get(`/orders/${first}`);
      expect(customerReads(erp)).toBeGreaterThan(afterFirst);
    });

    it("reads the ERP again for a submission right after a detail", async () => {
      const erp = fakeErp();
      const { server, first } = await setup(erp);

      await request(server).get(`/orders/${first}`);
      const afterDetail = customerReads(erp);
      await request(server).post(`/orders/${first}/submit`);

      expect(afterDetail).toBe(1);
      expect(customerReads(erp)).toBeGreaterThan(afterDetail);
    });

    it("reads the ERP again for an approval right after a detail", async () => {
      const erp = fakeErp();
      const { server } = await setup(erp);
      const waiting = await insertOrder("patricia", "C0010", {
        status: "AWAITING_FINANCE",
        totalCents: 1000,
      });

      sign("finance", "FINANCE");
      await request(server).get(`/orders/${waiting}`);
      const afterDetail = customerReads(erp);
      await request(server).post(`/orders/${waiting}/approve`);

      expect(afterDetail).toBe(1);
      expect(customerReads(erp)).toBeGreaterThan(afterDetail);
    });
  });

  it("uses the same live credit as submission when the synced figures disagree", async () => {
    const erp = fakeErp();
    erp.setCreditLimit(2_500_000);
    erp.addUnpaidTitle(500_000, "2026-12-20");
    erp.addTitle({
      numero: 2,
      valorCentavos: 1_000_000,
      vencimento: "2026-11-01",
      emissao: "2026-09-30",
      pedidoErp: 2,
      pagamento: null,
    });
    const { server } = withErp(erp);
    await insertCustomer("C0010", "Patrícia Lins", "ATIVO", 9_000_000);
    await insertProduct("P00012", { listPriceCents: 2_680_000 });
    const transit = await insertOrder("patricia", "C0010", {
      status: "SENDING",
      totalCents: 2_000_000,
    });
    const blocked = await insertOrder("patricia", "C0010", {
      status: "CREDIT_BLOCKED",
      totalCents: 2_680_000,
    });
    const twin = await insertOrder("patricia", "C0010", {
      totalCents: 2_680_000,
      items: [
        { productCode: "P00012", quantity: 1, unitPriceCents: 2_680_000 },
      ],
    });

    sign("finance", "FINANCE");
    const detail = await request(server).get(`/orders/${blocked}`);
    expect(detail.status).toBe(200);
    expect(detail.body.credit).toEqual({
      availableCents: 0,
      exceedsCents: 2_680_000,
      source: "erp",
    });
    expect(
      (await request(server).get(`/orders/${transit}`)).body.credit,
    ).toEqual({
      availableCents: 9_000_000,
      exceedsCents: 0,
      source: "synced",
    });

    sign("patricia", "SELLER");
    const submission = await request(server).post(`/orders/${twin}/submit`);
    expect(submission.body.credit).toMatchObject({
      availableCents: 0,
      exceedsCents: 2_680_000,
    });
  });

  it.each([404, 503, "deadline"] as const)(
    "falls back safely after an ERP customer failure: %s",
    async (failure) => {
      const erp = fakeErp();
      if (failure === "deadline") erp.hangCustomerReads();
      else erp.failCustomerReads(failure);
      const { server, logger } = withErp(erp);
      await insertCustomer("C0010", "Patrícia Lins");
      await insertReceivable("C0010", "2026-12-20", 500_000);
      await insertOrder("patricia", "C0010", {
        status: "SENDING",
        totalCents: 1_000_000,
      });
      const id = await insertOrder("patricia", "C0010", {
        totalCents: 750_000,
      });
      const result = await request(server).get(`/orders/${id}`);
      expect(result.status).toBe(200);
      expect(result.body.credit).toEqual({
        availableCents: 500_000,
        exceedsCents: 250_000,
        source: "synced",
      });
      const records = [
        ...logger.info.mock.calls,
        ...logger.warn.mock.calls,
        ...logger.error.mock.calls,
      ];
      expect(records).toHaveLength(1);
      expect(JSON.stringify(records)).toContain("ORDER_DETAIL_ERP_FAILED");
      expect(JSON.stringify(records)).not.toMatch(
        /synthetic-upstream-secret|C0010|00000000000191/,
      );
    },
    45_000,
  );

  it.each(["SENDING", "SENT", "SEND_ERROR"] as const)(
    "uses synced credit without an ERP call for %s",
    async (status) => {
      const erp = fakeErp();
      const { server } = withErp(erp);
      await insertCustomer("C0010", "Patrícia Lins");
      const id = await insertOrder("patricia", "C0010", { status });
      const result = await request(server).get(`/orders/${id}`);
      expect(result.status).toBe(200);
      expect(erp.calls).toHaveLength(0);
      expect(result.body.credit.source).toBe("synced");
    },
  );

  it.each([
    ["CREDIT_BLOCKED", true],
    ["REJECTED", true],
    ["DRAFT", false],
    ["SENT", false],
  ] as const)(
    "reports return eligibility for the owner of a %s order",
    async (status, eligible) => {
      const id = await insertOrder("patricia", "C0007", { status });
      const result = await request(app()).get(`/orders/${id}`);
      expect(result.status).toBe(200);
      expect(result.body.canReturnToDraft).toBe(eligible);
      expect(result.body.credit.source).toBe("synced");
    },
  );

  it("lets only the current portfolio seller request a return of a transferred SEND_ERROR order", async () => {
    const erp = fakeErp();
    const { server } = withErp(erp);
    const { before } = await insertTransferredCustomer();
    await db().order.update({
      where: { id: before },
      data: { status: "SEND_ERROR" },
    });
    const read = () => request(server).get(`/orders/${before}`);

    const received = await read();
    expect(received.status).toBe(200);
    expect(received.body.canReturnToDraft).toBe(true);

    sign("juliana", "SELLER");
    const former = await read();
    expect(former.status).toBe(200);
    expect(former.body).toMatchObject({
      canReturnToDraft: false,
      credit: null,
    });

    sign("manager", "MANAGER");
    expect((await read()).body.canReturnToDraft).toBe(false);
    sign("finance", "FINANCE");
    expect((await read()).body.canReturnToDraft).toBe(false);
    expect(erp.calls).toHaveLength(0);
  });
});

describe("GET /orders/:id reading a draft", () => {
  it("returns the stored lines ordered by code, with live description and unit", async () => {
    await insertProduct("P00031", { description: "Cabo Flexível" });
    await insertProduct("P00012");
    const id = await insertOrder("patricia", "C0007", {
      totalCents: 108_000,
      items: [
        { productCode: "P00031", quantity: 3, unitPriceCents: 4500 },
        { productCode: "P00012", quantity: 50, unitPriceCents: 1890 },
      ],
    });

    const response = await request(app()).get(`/orders/${id}`);

    expect(response.status).toBe(200);
    expect(response.body.items).toEqual([
      {
        productCode: "P00012",
        description: "Produto P00012",
        unit: "UN",
        quantity: 50,
        unitPriceCents: 1890,
        subtotalCents: 94_500,
        needsReview: false,
      },
      {
        productCode: "P00031",
        description: "Cabo Flexível",
        unit: "UN",
        quantity: 3,
        unitPriceCents: 4500,
        subtotalCents: 13_500,
        needsReview: false,
      },
    ]);
    expect(response.body).toMatchObject({
      id,
      status: "DRAFT",
      totalCents: 108_000,
      customer: { code: "C0007", companyName: "Cliente C0007" },
    });
  });

  it("keeps the stored price when the table price changes and the product is deactivated", async () => {
    await insertProduct("P00012");
    const id = await insertOrder("patricia", "C0007", {
      totalCents: 94_500,
      items: [{ productCode: "P00012", quantity: 50, unitPriceCents: 1890 }],
    });
    await db().product.update({
      where: { erpCode: "P00012" },
      data: { listPriceCents: 2000, active: false, description: "Novo nome" },
    });

    const response = await request(app()).get(`/orders/${id}`);

    expect(response.status).toBe(200);
    expect(response.body.items[0]).toMatchObject({
      unitPriceCents: 1890,
      subtotalCents: 94_500,
      description: "Novo nome",
    });
    expect(response.body.totalCents).toBe(94_500);
  });

  it("gives the credit position from the customer's receivables of today", async () => {
    await insertReceivable("C0007", "2026-12-20", 500_000);
    const exact = await insertOrder("patricia", "C0007", {
      totalCents: 1_500_000,
    });
    const above = await insertOrder("patricia", "C0007", {
      totalCents: 1_500_001,
    });

    const atLimit = await request(app()).get(`/orders/${exact}`);
    const over = await request(app()).get(`/orders/${above}`);

    expect(atLimit.body.credit).toEqual({
      availableCents: 1_500_000,
      exceedsCents: 0,
      source: "synced",
    });
    expect(over.body.credit).toEqual({
      availableCents: 1_500_000,
      exceedsCents: 1,
      source: "synced",
    });
  });

  it("does not refuse a draft whose customer became overdue or blocked", async () => {
    const id = await insertOrder("patricia", "C0007");
    await insertReceivable("C0007", "2026-11-17");
    await db().customer.update({
      where: { erpCode: "C0007" },
      data: { status: "BLOQUEADO" },
    });

    const response = await request(app()).get(`/orders/${id}`);

    expect(response.status).toBe(200);
    expect(response.body.credit.availableCents).toBe(1_400_000);
  });

  it("answers by role: 404 for another seller, 200 for manager and finance, 403 for the rest", async () => {
    const id = await insertOrder("patricia", "C0007");
    const statusFor = async (key: keyof typeof users, role: Role) => {
      sign(key, role);
      return (await request(app()).get(`/orders/${id}`)).status;
    };

    expect(await statusFor("juliana", "SELLER")).toBe(404);
    expect(await statusFor("manager", "MANAGER")).toBe(200);
    expect(await statusFor("finance", "FINANCE")).toBe(200);
    expect(await statusFor("noCode", "SELLER")).toBe(403);
    expect(await statusFor("admin", "ADMIN")).toBe(403);
  });

  it("answers 404 for an unknown id, 400 for a bad id and 401 without a session", async () => {
    expect((await request(app()).get(`/orders/${unknownId}`)).status).toBe(404);
    expect((await request(app()).get("/orders/not-a-uuid")).status).toBe(400);
    current = undefined;
    expect((await request(app()).get(`/orders/${unknownId}`)).status).toBe(401);
  });

  it("lets the creator read, without credit, after the customer moved to another seller", async () => {
    const id = await insertOrder("patricia", "C0007");
    await db().customer.update({
      where: { erpCode: "C0007" },
      data: { sellerCode: "Juliana Freitas" },
    });

    const response = await request(app()).get(`/orders/${id}`);

    expect(response.status).toBe(200);
    expect(response.body.credit).toBeNull();
  });
});

describe("PUT /orders/:id/items replacing the items", () => {
  const put = (id: string, body: unknown) =>
    request(app())
      .put(`/orders/${id}/items`)
      .send(body as object);
  const read = async (id: string) => (await readOrder(id)).body;

  it("prices from the table, sums duplicates and replaces every earlier line", async () => {
    await insertProduct("P00012", { listPriceCents: 1890 });
    await insertProduct("P00031", { listPriceCents: 4500 });
    const id = await insertOrder("patricia", "C0007");

    const first = await put(id, {
      items: [
        { productCode: "P00012", quantity: 40 },
        { productCode: "P00012", quantity: 10 },
        { productCode: "P00031", quantity: 3 },
      ],
    });

    expect(first.status).toBe(200);
    expect(first.body.items).toEqual([
      {
        productCode: "P00012",
        description: "Produto P00012",
        unit: "UN",
        quantity: 50,
        unitPriceCents: 1890,
        subtotalCents: 94_500,
        needsReview: false,
      },
      {
        productCode: "P00031",
        description: "Produto P00031",
        unit: "UN",
        quantity: 3,
        unitPriceCents: 4500,
        subtotalCents: 13_500,
        needsReview: false,
      },
    ]);
    expect(first.body.totalCents).toBe(108_000);
    // Reading adds the history, empty for an order inserted by the test, and
    // the ERP number, null until the order is sent.
    expect(await read(id)).toEqual({
      ...first.body,
      credit: { ...first.body.credit, source: "synced" },
      canReturnToDraft: false,
      erpOrderNumber: null,
      history: [],
      isOwner: true,
      submissionEnabled: false,
    });

    const second = await put(id, {
      items: [{ productCode: "P00031", quantity: 2 }],
    });

    expect(second.body.items).toHaveLength(1);
    expect(second.body.totalCents).toBe(9000);
    expect(await db().orderItem.count({ where: { orderId: id } })).toBe(1);
  });

  it("answers the same twice for the same replacement", async () => {
    await insertProduct("P00012");
    const id = await insertOrder("patricia", "C0007");
    const body = { items: [{ productCode: "P00012", quantity: 4 }] };

    const first = await put(id, body);
    const second = await put(id, body);

    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await db().orderItem.count({ where: { orderId: id } })).toBe(1);
  });

  it("flags metre units for review and keeps the quantity", async () => {
    await insertProduct("PM", { unit: "M" });
    await insertProduct("PMT", { unit: "MT" });
    await insertProduct("PLOW", { unit: "m " });
    await insertProduct("PUN", { unit: "UN" });
    const id = await insertOrder("patricia", "C0007");

    const response = await put(id, {
      items: ["PM", "PMT", "PLOW", "PUN"].map((productCode) => ({
        productCode,
        quantity: 300,
      })),
    });

    expect(response.status).toBe(200);
    const flags = Object.fromEntries(
      response.body.items.map(
        (item: { productCode: string; needsReview: boolean }) => [
          item.productCode,
          item.needsReview,
        ],
      ),
    );
    expect(flags).toEqual({ PM: true, PMT: true, PLOW: true, PUN: false });
    expect(
      response.body.items.every(
        (item: { quantity: number }) => item.quantity === 300,
      ),
    ).toBe(true);
    expect(response.body.totalCents).toBe(4 * 300 * 1890);
  });

  it("refuses a price or total from the client and leaves the draft unchanged", async () => {
    await insertProduct("P00012");
    const id = await insertOrder("patricia", "C0007", {
      totalCents: 1890,
      items: [{ productCode: "P00012", quantity: 1, unitPriceCents: 1890 }],
    });

    for (const key of [
      "unitPriceCents",
      "priceCents",
      "subtotalCents",
      "totalCents",
      "discount",
    ]) {
      const inItem = await put(id, {
        items: [{ productCode: "P00012", quantity: 9, [key]: 1 }],
      });
      const topLevel = await put(id, {
        items: [{ productCode: "P00012", quantity: 9 }],
        [key]: 1,
      });
      expect([inItem.status, topLevel.status]).toEqual([400, 400]);
    }
    const stored = await read(id);
    expect(stored.totalCents).toBe(1890);
    expect(stored.items).toHaveLength(1);
    expect(stored.items[0].quantity).toBe(1);
  });

  it("applies the quantity and size limits", async () => {
    await insertProduct("P00012");
    const id = await insertOrder("patricia", "C0007");
    const line = (quantity: unknown) => ({
      items: [{ productCode: "P00012", quantity }],
    });

    for (const bad of [0, -1, 1.5, "3", 10_000]) {
      expect((await put(id, line(bad))).status).toBe(400);
    }
    expect((await put(id, {})).status).toBe(400);
    const fiftyOne = Array.from({ length: 51 }, (_, index) => ({
      productCode: `X${String(index)}`,
      quantity: 1,
    }));
    expect((await put(id, { items: fiftyOne })).status).toBe(400);
    expect((await read(id)).items).toEqual([]);

    expect((await put(id, line(1))).status).toBe(200);
    expect((await put(id, line(9999))).status).toBe(200);
    const sum = await put(id, {
      items: [
        { productCode: "P00012", quantity: 6000 },
        { productCode: "P00012", quantity: 6000 },
      ],
    });
    expect(sum.status).toBe(422);
    expect((await read(id)).items[0].quantity).toBe(9999);

    const emptied = await put(id, { items: [] });
    expect(emptied.status).toBe(200);
    expect(emptied.body.items).toEqual([]);
    expect(emptied.body.totalCents).toBe(0);
  });

  it("accepts 50 distinct lines", async () => {
    const codes = Array.from(
      { length: 50 },
      (_, index) => `L${String(index).padStart(2, "0")}`,
    );
    for (const code of codes) {
      await insertProduct(code);
    }
    const id = await insertOrder("patricia", "C0007");

    const response = await put(id, {
      items: codes.map((productCode) => ({ productCode, quantity: 1 })),
    });

    expect(response.status).toBe(200);
    expect(response.body.items).toHaveLength(50);
  });

  it("refuses an inactive or unknown product and keeps the previous items", async () => {
    await insertProduct("P00012");
    await insertProduct("POFF", { active: false });
    const id = await insertOrder("patricia", "C0007", {
      totalCents: 1890,
      items: [{ productCode: "P00012", quantity: 1, unitPriceCents: 1890 }],
    });

    const bodies = [
      { items: [{ productCode: "POFF", quantity: 1 }] },
      { items: [{ productCode: "NOPE", quantity: 1 }] },
      {
        items: [
          { productCode: "P00012", quantity: 2 },
          { productCode: "POFF", quantity: 1 },
        ],
      },
      {
        items: [
          { productCode: "P00012", quantity: 2 },
          { productCode: "NOPE", quantity: 1 },
        ],
      },
    ];
    for (const body of bodies) {
      expect((await put(id, body)).status).toBe(422);
    }
    const stored = await read(id);
    expect(stored.totalCents).toBe(1890);
    expect(stored.items).toHaveLength(1);
    expect(stored.items[0].quantity).toBe(1);
  });

  it("names the refused products in the 422 and keeps the draft", async () => {
    await insertProduct("P00012");
    await insertProduct("POFF", { active: false });
    const id = await insertOrder("patricia", "C0007", {
      totalCents: 1890,
      items: [{ productCode: "P00012", quantity: 1, unitPriceCents: 1890 }],
    });

    const refused = await put(id, {
      items: [
        { productCode: "POFF", quantity: 1 },
        { productCode: "P00012", quantity: 1 },
        { productCode: "NOPE", quantity: 1 },
      ],
    });
    const tooMany = await put(id, {
      items: [
        { productCode: "P00012", quantity: 6000 },
        { productCode: "P00012", quantity: 6000 },
      ],
    });

    expect(refused.status).toBe(422);
    expect(refused.body.type).toBe(
      "https://node-boilerplate.dev/problems/product-not-available",
    );
    expect(refused.body.productCodes).toEqual(["NOPE", "POFF"]);
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.type).toBe(
      "https://node-boilerplate.dev/problems/quantity-too-large",
    );
    expect(tooMany.body.productCodes).toEqual(["P00012"]);
    expect((await read(id)).totalCents).toBe(1890);
  });

  it("refuses a total that does not fit and saves nothing", async () => {
    await insertProduct("PBIG", { listPriceCents: 300_000 });
    const id = await insertOrder("patricia", "C0007");

    const response = await put(id, {
      items: [{ productCode: "PBIG", quantity: 9999 }],
    });

    expect(response.status).toBe(422);
    expect((await read(id)).items).toEqual([]);
  });

  it("stores the table price at the time of the replacement", async () => {
    await insertProduct("P00012", { listPriceCents: 1890 });
    await insertProduct("P00031", { listPriceCents: 4500 });
    const id = await insertOrder("patricia", "C0007");
    await put(id, { items: [{ productCode: "P00012", quantity: 2 }] });
    await db().product.update({
      where: { erpCode: "P00012" },
      data: { listPriceCents: 2000, active: false },
    });
    await db().product.update({
      where: { erpCode: "P00031" },
      data: { listPriceCents: 5000 },
    });

    expect((await read(id)).items[0].unitPriceCents).toBe(1890);
    expect(
      (await put(id, { items: [{ productCode: "P00012", quantity: 2 }] }))
        .status,
    ).toBe(422);
    const repriced = await put(id, {
      items: [{ productCode: "P00031", quantity: 2 }],
    });
    expect(repriced.status).toBe(200);
    expect(repriced.body.items[0].unitPriceCents).toBe(5000);
    expect(repriced.body.totalCents).toBe(10_000);
  });
});

describe("PUT /orders/:id/items access and state", () => {
  const put = (id: string, body: unknown) =>
    request(app())
      .put(`/orders/${id}/items`)
      .send(body as object);
  const replacement = { items: [{ productCode: "P00012", quantity: 7 }] };

  async function draftWithOneLine() {
    await insertProduct("P00012");
    return insertOrder("patricia", "C0007", {
      totalCents: 1890,
      items: [{ productCode: "P00012", quantity: 1, unitPriceCents: 1890 }],
    });
  }

  async function snapshot(id: string) {
    const stored = await db().order.findUniqueOrThrow({
      where: { id },
      include: { items: true },
    });
    return {
      status: stored.status,
      totalCents: stored.totalCents,
      updatedAt: stored.updatedAt,
      items: stored.items.map((item) => [item.productCode, item.quantity]),
      changes: await db().orderStatusChange.count({ where: { orderId: id } }),
    };
  }

  it.each([
    "SENDING",
    "SENT",
    "SEND_ERROR",
    "CREDIT_BLOCKED",
    "AWAITING_FINANCE",
    "APPROVED",
    "REJECTED",
  ] as const)(
    "answers 409 for an order in %s and changes nothing",
    async (status) => {
      await insertProduct("P00012");
      const id = await insertOrder("patricia", "C0007", {
        status,
        totalCents: 1890,
        items: [{ productCode: "P00012", quantity: 1, unitPriceCents: 1890 }],
      });
      const before = await snapshot(id);

      const response = await put(id, replacement);

      expect(response.status).toBe(409);
      expect(response.body.type).toBe(
        "https://node-boilerplate.dev/problems/order-not-draft",
      );
      expect(await snapshot(id)).toEqual(before);
      expect((await request(app()).get(`/orders/${id}`)).status).toBe(200);
    },
  );

  it("answers 409 with the reasons when the customer became overdue or blocked, and keeps the items", async () => {
    const id = await draftWithOneLine();
    const before = await snapshot(id);

    await insertReceivable("C0007", "2026-11-17");
    const overdue = await put(id, replacement);
    await db().customer.update({
      where: { erpCode: "C0007" },
      data: { status: "BLOQUEADO" },
    });
    const both = await put(id, replacement);

    expect(overdue.status).toBe(409);
    expect(overdue.body.type).toBe(
      "https://node-boilerplate.dev/problems/customer-not-eligible",
    );
    expect(overdue.body.reasons).toEqual(["OVERDUE_RECEIVABLES"]);
    expect(both.body.reasons).toEqual([
      "OVERDUE_RECEIVABLES",
      "CUSTOMER_BLOCKED",
    ]);
    expect(await snapshot(id)).toEqual(before);
    expect((await request(app()).get(`/orders/${id}`)).status).toBe(200);
  });

  it("answers 404 for another seller, 403 for a seller without code and other roles, changing nothing", async () => {
    const id = await draftWithOneLine();
    const before = await snapshot(id);

    sign("juliana", "SELLER");
    expect((await put(id, replacement)).status).toBe(404);
    sign("noCode", "SELLER");
    expect((await put(id, replacement)).status).toBe(403);
    for (const [key, role] of [
      ["manager", "MANAGER"],
      ["finance", "FINANCE"],
      ["admin", "ADMIN"],
    ] as const) {
      sign(key, role);
      expect((await put(id, replacement)).status).toBe(403);
    }

    expect(await snapshot(id)).toEqual(before);
  });

  it("answers 403 to the creator after the customer moved to another seller", async () => {
    const id = await draftWithOneLine();
    const before = await snapshot(id);
    await db().customer.update({
      where: { erpCode: "C0007" },
      data: { sellerCode: "Juliana Freitas" },
    });

    const response = await put(id, replacement);

    expect(response.status).toBe(403);
    expect(await snapshot(id)).toEqual(before);
  });

  it("answers 404 for an unknown id, 400 for a bad id and 401 without a session", async () => {
    expect((await put(unknownId, replacement)).status).toBe(404);
    expect((await put("not-a-uuid", replacement)).status).toBe(400);
    current = undefined;
    expect((await put(unknownId, replacement)).status).toBe(401);
  });
});

describe("PUT /orders/:id/items atomicity and concurrency", () => {
  const put = (id: string, body: unknown) =>
    request(app())
      .put(`/orders/${id}/items`)
      .send(body as object);
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  async function storedState(id: string) {
    const order = await db().order.findUniqueOrThrow({
      where: { id },
      include: { items: { orderBy: { productCode: "asc" } } },
    });
    return {
      status: order.status,
      totalCents: order.totalCents,
      items: order.items.map(
        (item) => [item.productCode, item.quantity] as const,
      ),
      itemsTotal: order.items.reduce(
        (sum, item) => sum + item.quantity * item.unitPriceCents,
        0,
      ),
    };
  }

  it("rolls everything back when a replacement fails halfway", async () => {
    await insertProduct("P00012");
    const id = await insertOrder("patricia", "C0007", {
      totalCents: 1890,
      items: [{ productCode: "P00012", quantity: 1, unitPriceCents: 1890 }],
    });
    const before = await storedState(id);

    const failure = await createOrdersRepository(db())
      .replaceItems({
        orderId: id,
        items: [
          {
            productCode: "NOT-A-PRODUCT",
            quantity: 1,
            unitPriceCents: 100,
            needsReview: false,
          },
        ],
        totalCents: 100,
        changedAt: new Date("2026-11-29T15:00:00Z"),
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(
      "Order data could not be read or saved.",
    );
    expect((failure as Error).cause).toBeUndefined();
    expect(await storedState(id)).toEqual(before);
  });

  it("touches nothing and reports it when the order is no longer a DRAFT", async () => {
    await insertProduct("P00012");
    await insertProduct("P00031");
    const id = await insertOrder("patricia", "C0007", {
      status: "SENDING",
      totalCents: 1890,
      items: [{ productCode: "P00012", quantity: 1, unitPriceCents: 1890 }],
    });
    const before = await storedState(id);

    const saved = await createOrdersRepository(db()).replaceItems({
      orderId: id,
      items: [
        {
          productCode: "P00031",
          quantity: 4,
          unitPriceCents: 1890,
          needsReview: false,
        },
      ],
      totalCents: 7560,
      changedAt: new Date("2026-11-29T15:00:00Z"),
    });

    expect(saved).toBe(false);
    expect(await storedState(id)).toEqual(before);
  });

  it.each(["FOR UPDATE", "FOR NO KEY UPDATE"] as const)(
    "waits for the row lock held by another transaction (%s)",
    async (lockMode) => {
      await insertProduct("P00012");
      const id = await insertOrder("patricia", "C0007");
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked: () => void = () => undefined;
      const lockTaken = new Promise<void>((resolve) => {
        locked = resolve;
      });

      const holder = db().$transaction(async (transaction) => {
        await transaction.$queryRawUnsafe(
          `SELECT id FROM orders WHERE id = '${id}'::uuid ${lockMode}`,
        );
        locked();
        await gate;
      });
      await lockTaken;

      let finished = false;
      const pending = put(id, {
        items: [{ productCode: "P00012", quantity: 2 }],
      }).then((response) => {
        finished = true;
        return response;
      });
      await sleep(400);
      expect(finished).toBe(false);
      expect((await storedState(id)).items).toEqual([]);

      release();
      await holder;
      const response = await pending;
      expect(response.status).toBe(200);
      expect((await storedState(id)).items).toEqual([["P00012", 2]]);
    },
  );

  it("answers 409 and keeps the items when the status changes while the replacement waits", async () => {
    await insertProduct("P00012");
    await insertProduct("P00031");
    const id = await insertOrder("patricia", "C0007", {
      totalCents: 1890,
      items: [{ productCode: "P00012", quantity: 1, unitPriceCents: 1890 }],
    });
    const before = await storedState(id);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => undefined;
    const lockTaken = new Promise<void>((resolve) => {
      locked = resolve;
    });

    // Another transaction holds the order, then moves it out of DRAFT.
    const holder = db().$transaction(async (transaction) => {
      await transaction.$queryRawUnsafe(
        `SELECT id FROM orders WHERE id = '${id}'::uuid FOR UPDATE`,
      );
      locked();
      await gate;
      await transaction.order.update({
        where: { id },
        data: { status: "SENDING" },
      });
    });
    await lockTaken;

    // The service still reads a DRAFT, then waits for the lock in the write.
    // `.then` is what makes supertest send the request right now.
    const pending = put(id, {
      items: [{ productCode: "P00031", quantity: 4 }],
    }).then((answer) => answer);
    await sleep(400);
    release();
    await holder;
    const response = await pending;

    expect(response.status).toBe(409);
    expect(response.body.type).toBe(
      "https://node-boilerplate.dev/problems/order-not-draft",
    );
    const after = await storedState(id);
    expect(after).toEqual({ ...before, status: "SENDING" });
  });

  it("stores the injected time as the update time of the order", async () => {
    await insertProduct("P00012");
    const id = await insertOrder("patricia", "C0007");
    const changedAt = new Date("2026-11-29T15:00:00Z");

    await createOrdersRepository(db()).replaceItems({
      orderId: id,
      items: [
        {
          productCode: "P00012",
          quantity: 1,
          unitPriceCents: 1890,
          needsReview: false,
        },
      ],
      totalCents: 1890,
      changedAt,
    });

    const stored = await db().order.findUniqueOrThrow({ where: { id } });
    expect(stored.updatedAt).toEqual(changedAt);
  });

  it("never mixes two replacements that run at the same time", async () => {
    await insertProduct("P1", { listPriceCents: 1000 });
    await insertProduct("P2", { listPriceCents: 2000 });
    await insertProduct("P3", { listPriceCents: 3000 });
    const bodyA = { items: [{ productCode: "P1", quantity: 3 }] };
    const bodyB = {
      items: [
        { productCode: "P2", quantity: 5 },
        { productCode: "P3", quantity: 1 },
      ],
    };

    const winners: string[] = [];
    for (let round = 0; round < 20; round += 1) {
      const id = await insertOrder("patricia", "C0007");

      const [first, second] = await Promise.all([
        put(id, bodyA),
        put(id, bodyB),
      ]);

      expect([first.status, second.status]).toEqual([200, 200]);
      const state = await storedState(id);
      const isA = JSON.stringify(state.items) === JSON.stringify([["P1", 3]]);
      const isB =
        JSON.stringify(state.items) ===
        JSON.stringify([
          ["P2", 5],
          ["P3", 1],
        ]);
      expect(isA || isB).toBe(true);
      expect(state.totalCents).toBe(state.itemsTotal);
      winners.push(isA ? "A" : "B");
    }
    expect(winners).toHaveLength(20);
  });

  it("never changes items of an order whose status changed at the same time", async () => {
    await insertProduct("P00012");
    await insertProduct("P00031");
    const bodyA = { items: [{ productCode: "P00031", quantity: 4 }] };

    for (let round = 0; round < 20; round += 1) {
      const id = await insertOrder("patricia", "C0007", {
        totalCents: 1890,
        items: [{ productCode: "P00012", quantity: 1, unitPriceCents: 1890 }],
      });

      const [response] = await Promise.all([
        put(id, bodyA),
        db().order.update({ where: { id }, data: { status: "SENDING" } }),
      ]);

      const state = await storedState(id);
      expect(state.status).toBe("SENDING");
      if (response.status === 200) {
        expect(state.items).toEqual([["P00031", 4]]);
      } else {
        expect(response.status).toBe(409);
        expect(state.items).toEqual([["P00012", 1]]);
        expect(state.totalCents).toBe(1890);
      }
      expect(state.totalCents).toBe(state.itemsTotal);
    }
  });
});

describe("other roles are refused before the body is read", () => {
  it("answers 403, not 400, to MANAGER, FINANCE and ADMIN with an invalid body", async () => {
    const id = await insertOrder("patricia", "C0007");
    for (const [key, role] of [
      ["manager", "MANAGER"],
      ["finance", "FINANCE"],
      ["admin", "ADMIN"],
    ] as const) {
      sign(key, role);
      const created = await request(app())
        .post("/orders")
        .send({ customerCode: "C0007", discount: 10 });
      const replaced = await request(app())
        .put(`/orders/${id}/items`)
        .send({ items: [{ productCode: "P00012", quantity: 0 }] });
      expect([created.status, replaced.status]).toEqual([403, 403]);
    }
    expect(await orderCount()).toBe(1);
  });
});

function list(query: Record<string, string> = {}) {
  return request(app()).get("/orders").query(query);
}

async function listedIds(query: Record<string, string> = {}) {
  const response = await list(query);
  expect(response.status).toBe(200);
  return (response.body.orders as { id: string }[]).map((order) => order.id);
}

const sorted = (ids: string[]) => [...ids].sort();

function moveCustomer(erpCode: string, sellerCode: string) {
  return db().customer.update({ where: { erpCode }, data: { sellerCode } });
}

function renameCustomer(erpCode: string, companyName: string) {
  return db().customer.update({ where: { erpCode }, data: { companyName } });
}

// Comercial Surubim (C0009) moves from Juliana to Patrícia between the order
// Juliana creates and the one Patrícia creates.
async function insertTransferredCustomer() {
  await insertCustomer("C0009", "Juliana Freitas");
  const before = await insertOrder("juliana", "C0009", {
    createdAt: new Date("2026-11-18T13:00:00Z"),
  });
  await moveCustomer("C0009", "Patrícia Lins");
  const after = await insertOrder("patricia", "C0009", {
    status: "SENT",
    createdAt: new Date("2026-11-21T13:00:00Z"),
  });
  return { before, after };
}

describe("GET /orders listing", () => {
  it("lists a seller's orders newest first with exactly the contract fields", async () => {
    await renameCustomer("C0007", "Construtora Maracatu");
    await insertCustomer("C0010", "Patrícia Lins");
    await renameCustomer("C0010", "Elétrica Suape");
    const sent = await insertOrder("patricia", "C0007", {
      status: "SENT",
      totalCents: 94_500,
      erpOrderNumber: 70_001,
      createdAt: new Date("2026-11-27T13:00:00Z"),
    });
    const waiting = await insertOrder("patricia", "C0010", {
      status: "AWAITING_FINANCE",
      totalCents: 3_000_000,
      createdAt: new Date("2026-11-28T13:00:00Z"),
    });
    await insertOrder("juliana", "C0008");

    const response = await list();

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      orders: [
        {
          id: waiting,
          customer: { code: "C0010", companyName: "Elétrica Suape" },
          seller: "Patrícia Lins",
          createdAt: "2026-11-28T13:00:00.000Z",
          totalCents: 3_000_000,
          status: "AWAITING_FINANCE",
          erpOrderNumber: null,
        },
        {
          id: sent,
          customer: { code: "C0007", companyName: "Construtora Maracatu" },
          seller: "Patrícia Lins",
          createdAt: "2026-11-27T13:00:00.000Z",
          totalCents: 94_500,
          status: "SENT",
          erpOrderNumber: 70_001,
        },
      ],
      page: 1,
      totalPages: 1,
    });
  });

  it.each(["manager", "finance"] as const)(
    "lists every order to the %s and filters by the stored seller",
    async (key) => {
      const own = await insertOrder("patricia", "C0007");
      const other = await insertOrder("juliana", "C0008");
      const surubim = await insertTransferredCustomer();
      sign(key, key === "manager" ? "MANAGER" : "FINANCE");

      expect(sorted(await listedIds())).toEqual(
        sorted([own, other, surubim.before, surubim.after]),
      );
      expect(sorted(await listedIds({ seller: "Juliana Freitas" }))).toEqual(
        sorted([other, surubim.before]),
      );
    },
  );

  it("shows the stored seller, instant and cents after a transfer", async () => {
    await insertCustomer("C0009", "Juliana Freitas");
    const id = await insertOrder("juliana", "C0009", {
      totalCents: 123_456,
      createdAt: new Date("2026-11-18T13:45:30.123Z"),
    });
    await moveCustomer("C0009", "Patrícia Lins");
    sign("manager", "MANAGER");

    const response = await list();

    expect(response.status).toBe(200);
    expect(response.body.orders).toEqual([
      {
        id,
        customer: { code: "C0009", companyName: "Cliente C0009" },
        seller: "Juliana Freitas",
        createdAt: "2026-11-18T13:45:30.123Z",
        totalCents: 123_456,
        status: "DRAFT",
        erpOrderNumber: null,
      },
    ]);
  });

  it("combines the filters for a manager and never widens a seller's view", async () => {
    const own = await insertOrder("patricia", "C0007", { status: "SENT" });
    await insertOrder("juliana", "C0008", { status: "SENT" });
    const surubim = await insertTransferredCustomer();

    sign("manager", "MANAGER");
    expect(sorted(await listedIds({ customer: "C0009" }))).toEqual(
      sorted([surubim.before, surubim.after]),
    );
    expect(await listedIds({ customer: "C0009", status: "DRAFT" })).toEqual([
      surubim.before,
    ]);
    expect(
      await listedIds({
        customer: "C0009",
        status: "SENT",
        seller: "Patrícia Lins",
      }),
    ).toEqual([surubim.after]);
    expect(
      await listedIds({ customer: "C0009", seller: "Marcos Viana" }),
    ).toEqual([]);

    sign("patricia", "SELLER");
    expect(await listedIds({ customer: "C0007" })).toEqual([own]);
    expect(await listedIds({ customer: "C0009", status: "DRAFT" })).toEqual([
      surubim.before,
    ]);
    const foreign = await list({ customer: "C0008", status: "SENT" });
    expect(foreign.status).toBe(200);
    expect(foreign.body).toEqual({ orders: [], page: 1, totalPages: 0 });
  });

  it("gives each seller exactly the own creations and portfolio, for every status filter", async () => {
    await insertCustomer("C0009", "Juliana Freitas");
    const statuses: OrderStatus[] = [
      "DRAFT",
      "SENDING",
      "SENT",
      "SEND_ERROR",
      "CREDIT_BLOCKED",
      "AWAITING_FINANCE",
      "APPROVED",
      "REJECTED",
    ];
    const rows = [];
    for (const status of statuses) {
      rows.push({
        status,
        // Only Patrícia's, only Juliana's, and Juliana's creation for a
        // customer that is now Patrícia's, which both see.
        patricia: await insertOrder("patricia", "C0007", { status }),
        juliana: await insertOrder("juliana", "C0008", { status }),
        both: await insertOrder("juliana", "C0009", { status }),
      });
    }
    await moveCustomer("C0009", "Patrícia Lins");

    for (const key of ["patricia", "juliana"] as const) {
      sign(key, "SELLER");
      expect(sorted(await listedIds())).toEqual(
        sorted(rows.flatMap((row) => [row[key], row.both])),
      );
      for (const row of rows) {
        expect(sorted(await listedIds({ status: row.status }))).toEqual(
          sorted([row[key], row.both]),
        );
      }
    }
  });

  it("refuses an admin and a seller without code, and asks for a session", async () => {
    await insertOrder("noCode", "C0007");

    sign("admin", "ADMIN");
    expect((await list()).status).toBe(403);
    expect((await list({ status: "ENVIADO" })).status).toBe(403);
    sign("noCode", "SELLER");
    expect((await list()).status).toBe(403);
    current = undefined;
    expect((await list()).status).toBe(401);
  });

  it("refuses the seller filter from a seller, even with the own code", async () => {
    for (const seller of ["Juliana Freitas", "Patrícia Lins"]) {
      expect((await list({ seller })).status).toBe(400);
    }
  });

  it("pages by 20, newest first and then by id, counting only visible orders", async () => {
    sign("manager", "MANAGER");
    expect((await list()).body).toEqual({
      orders: [],
      page: 1,
      totalPages: 0,
    });

    const sameInstant = new Date("2026-11-20T12:00:00Z");
    const tied: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      tied.push(
        await insertOrder("patricia", "C0007", { createdAt: sameInstant }),
      );
    }
    expect((await list()).body.totalPages).toBe(1);

    const oldest = await insertOrder("patricia", "C0007", {
      createdAt: new Date("2026-11-19T12:00:00Z"),
    });
    const first = await list();
    expect(first.body).toMatchObject({ page: 1, totalPages: 2 });
    expect(await listedIds()).toEqual(sorted(tied).reverse());
    expect((await list({ page: "2" })).body.totalPages).toBe(2);
    expect(await listedIds({ page: "2" })).toEqual([oldest]);
    expect((await list({ page: "3" })).body).toEqual({
      orders: [],
      page: 3,
      totalPages: 2,
    });

    const foreign = await insertOrder("juliana", "C0008");
    sign("patricia", "SELLER");
    expect((await list()).body.totalPages).toBe(2);
    expect(await listedIds({ page: "2" })).toEqual([oldest]);
    sign("juliana", "SELLER");
    expect((await list()).body.totalPages).toBe(1);
    expect(await listedIds()).toEqual([foreign]);
  });
});

function readOrder(id: string) {
  return request(app()).get(`/orders/${id}`);
}

describe("GET /orders/:id visibility", () => {
  it("applies the transfer rule in both directions", async () => {
    const { before, after } = await insertTransferredCustomer();
    await insertReceivable("C0009", "2026-12-20", 500_000);

    sign("patricia", "SELLER");
    const received = await readOrder(before);
    expect(received.status).toBe(200);
    expect(received.body.credit).toEqual({
      availableCents: 1_500_000,
      exceedsCents: 0,
      source: "synced",
    });
    expect((await readOrder(after)).status).toBe(200);

    sign("juliana", "SELLER");
    expect(await listedIds()).toEqual([before]);
    const former = await readOrder(before);
    expect(former.status).toBe(200);
    expect(former.body.credit).toBeNull();
    expect((await readOrder(after)).status).toBe(404);
    const write = await request(app())
      .put(`/orders/${before}/items`)
      .send({ items: [] });
    expect(write.status).toBe(403);
  });

  it("answers an order of a customer never in the portfolio like an unknown one", async () => {
    const id = await insertOrder("patricia", "C0007");
    sign("juliana", "SELLER");

    const hidden = await readOrder(id);
    const unknown = await readOrder(unknownId);

    expect([hidden.status, unknown.status]).toEqual([404, 404]);
    expect(hidden.body).not.toHaveProperty("isOwner");
    expect(hidden.body.title).toBe(unknown.body.title);
    expect(hidden.body.detail).toBe(unknown.body.detail);
  });

  it("refuses an admin and a seller without code, also for the own creation", async () => {
    const id = await insertOrder("noCode", "C0007");

    const refused = async (target: string, status: number) => {
      const response = await readOrder(target);
      expect(response.status).toBe(status);
      expect(response.body).not.toHaveProperty("isOwner");
    };
    sign("admin", "ADMIN");
    await refused(id, 403);
    await refused("not-a-uuid", 403);
    sign("noCode", "SELLER");
    await refused(id, 403);
    await refused(unknownId, 403);
    current = undefined;
    await refused(id, 401);
  });

  it.each(["manager", "finance"] as const)(
    "gives the %s the credit position of a seller's order",
    async (key) => {
      await insertReceivable("C0007", "2026-12-20", 500_000);
      const id = await insertOrder("patricia", "C0007", {
        totalCents: 1_500_001,
      });
      sign(key, key === "manager" ? "MANAGER" : "FINANCE");

      const response = await readOrder(id);

      expect(response.status).toBe(200);
      expect(response.body.credit).toEqual({
        availableCents: 1_500_000,
        exceedsCents: 1,
        source: "synced",
      });
    },
  );

  it("follows the seller code of the user on every request", async () => {
    const created = await insertOrder("patricia", "C0007");
    const other = await insertOrder("juliana", "C0008");
    expect(await listedIds()).toEqual([created]);
    expect((await readOrder(other)).status).toBe(404);

    await db().user.update({
      where: { id: users.patricia },
      data: { sellerCode: "Juliana Freitas" },
    });

    expect(sorted(await listedIds())).toEqual(sorted([created, other]));
    expect((await readOrder(other)).body.credit).not.toBeNull();
    const own = await readOrder(created);
    expect(own.status).toBe(200);
    expect(own.body.credit).toBeNull();
  });

  it("returns the history in order, with names and roles and no e-mail", async () => {
    await insertProduct("P00031");
    await insertProduct("P00012");
    const id = await insertOrder("patricia", "C0007", {
      status: "APPROVED",
      totalCents: 8_280,
      items: [
        { productCode: "P00031", quantity: 1, unitPriceCents: 4500 },
        { productCode: "P00012", quantity: 2, unitPriceCents: 1890 },
      ],
    });
    const later = new Date("2026-11-28T13:00:00Z");
    // Stored out of order: the date decides first, then the entry id.
    const entries = [
      {
        fromStatus: "DRAFT" as const,
        toStatus: "AWAITING_FINANCE" as const,
        changedByUserId: users.patricia,
        changedAt: later,
        note: null,
      },
      {
        fromStatus: "AWAITING_FINANCE" as const,
        toStatus: "APPROVED" as const,
        changedByUserId: users.finance,
        changedAt: later,
        note: "  Liberado pelo financeiro.  ",
      },
      {
        fromStatus: null,
        toStatus: "DRAFT" as const,
        changedByUserId: users.patricia,
        changedAt: new Date("2026-11-27T13:00:00Z"),
        note: null,
      },
    ];
    for (const entry of entries) {
      await db().orderStatusChange.create({ data: { orderId: id, ...entry } });
    }

    const response = await readOrder(id);

    expect(response.status).toBe(200);
    const patricia = { name: "Patrícia Lins", role: "SELLER" };
    expect(response.body.history).toEqual([
      {
        fromStatus: null,
        toStatus: "DRAFT",
        changedBy: patricia,
        changedAt: "2026-11-27T13:00:00.000Z",
        note: null,
      },
      {
        fromStatus: "DRAFT",
        toStatus: "AWAITING_FINANCE",
        changedBy: patricia,
        changedAt: "2026-11-28T13:00:00.000Z",
        note: null,
      },
      {
        fromStatus: "AWAITING_FINANCE",
        toStatus: "APPROVED",
        changedBy: { name: null, role: "FINANCE" },
        changedAt: "2026-11-28T13:00:00.000Z",
        note: "  Liberado pelo financeiro.  ",
      },
    ]);
    expect(
      response.body.items.map(
        (item: { productCode: string; subtotalCents: number }) => [
          item.productCode,
          item.subtotalCents,
        ],
      ),
    ).toEqual([
      ["P00012", 3780],
      ["P00031", 4500],
    ]);
    expect(response.text).not.toContain("@example.com");
  });
});

describe("GET /orders/:id ownership", () => {
  it("says that the seller owns the own order of the portfolio", async () => {
    const id = await insertOrder("patricia", "C0007");

    const response = await readOrder(id);

    expect(response.status).toBe(200);
    expect(response.body.isOwner).toBe(true);
  });

  it("denies ownership to a seller who sees a colleague's order", async () => {
    const { before } = await insertTransferredCustomer();

    const response = await readOrder(before);

    expect(response.status).toBe(200);
    expect(response.body.isOwner).toBe(false);
    expect(response.body.credit).not.toBeNull();
  });

  it.each(["manager", "finance"] as const)(
    "denies ownership to the %s",
    async (key) => {
      const id = await insertOrder("patricia", "C0007");
      sign(key, key === "manager" ? "MANAGER" : "FINANCE");

      const response = await readOrder(id);

      expect(response.status).toBe(200);
      expect(response.body.isOwner).toBe(false);
      expect(response.body.credit).not.toBeNull();
    },
  );

  it("denies ownership to the creator after the customer moved away", async () => {
    const { before } = await insertTransferredCustomer();
    sign("juliana", "SELLER");

    const response = await readOrder(before);

    expect(response.status).toBe(200);
    expect(response.body.isOwner).toBe(false);
    expect(response.body.credit).toBeNull();
  });

  it("follows the seller code of the owner on every read", async () => {
    const id = await insertOrder("patricia", "C0007");
    const ownership = async () => (await readOrder(id)).body.isOwner as unknown;
    const rename = (sellerCode: string) =>
      db().user.update({
        where: { id: users.patricia },
        data: { sellerCode },
      });

    expect(await ownership()).toBe(true);
    await rename("Marcos Viana");
    expect(await ownership()).toBe(false);
    await rename("Patrícia Lins");
    expect(await ownership()).toBe(true);
  });

  it.each(["patricia", "juliana"] as const)(
    "tells %s that a transferred draft is not owned, and refuses every write",
    async (key) => {
      await insertProduct("P00012");
      const { before } = await insertTransferredCustomer();
      await db().orderItem.create({
        data: {
          orderId: before,
          productCode: "P00012",
          quantity: 1,
          unitPriceCents: 1890,
          needsReview: false,
        },
      });
      await db().orderStatusChange.create({
        data: {
          orderId: before,
          toStatus: "DRAFT",
          changedByUserId: users.juliana,
          changedAt: new Date("2026-11-18T13:00:00Z"),
        },
      });
      const stored = () =>
        db().order.findUniqueOrThrow({
          where: { id: before },
          include: { items: true, statusChanges: true },
        });
      const untouched = await stored();
      sign(key, "SELLER");

      const read = await readOrder(before);
      expect(read.status).toBe(200);
      expect(read.body.isOwner).toBe(false);

      const writes = [
        await request(app())
          .put(`/orders/${before}/items`)
          .send({ items: [{ productCode: "P00012", quantity: 2 }] }),
        await request(app()).post(`/orders/${before}/submit`),
        await request(app()).post(`/orders/${before}/retry`),
        await request(app())
          .post(`/orders/${before}/forward`)
          .send({ justification: "Justificativa fictícia de teste." }),
        await request(app()).post(`/orders/${before}/back-to-draft`),
      ];
      // Both read the order (200), so a 404 would hide nothing: Patricia holds
      // the customer but did not create it, Juliana created it but lost the
      // customer. Only an order the seller cannot read looks missing (RN-08).
      expect(writes.map((write) => write.status)).toEqual([
        403, 403, 403, 403, 403,
      ]);
      expect(await stored()).toEqual(untouched);
    },
  );

  it("lets the seller replace the items of a draft read as owned", async () => {
    await insertProduct("P00012");
    const id = await insertOrder("patricia", "C0007");

    expect((await readOrder(id)).body.isOwner).toBe(true);
    const write = await request(app())
      .put(`/orders/${id}/items`)
      .send({ items: [{ productCode: "P00012", quantity: 2 }] });

    expect(write.status).toBe(200);
  });

  it.each(["patricia", "manager"] as const)(
    "answers %s with a boolean and no data of the creator",
    async (key) => {
      const id = await insertOrder("patricia", "C0007");
      await db().orderStatusChange.create({
        data: {
          orderId: id,
          toStatus: "DRAFT",
          changedByUserId: users.patricia,
          changedAt: new Date("2026-11-27T13:00:00Z"),
        },
      });
      sign(key, key === "manager" ? "MANAGER" : "SELLER");

      const response = await readOrder(id);

      expect(response.status).toBe(200);
      expect(Object.keys(response.body as object).sort()).toEqual([
        "canReturnToDraft",
        "credit",
        "customer",
        "erpOrderNumber",
        "history",
        "id",
        "isOwner",
        "items",
        "status",
        "submissionEnabled",
        "totalCents",
      ]);
      expect(typeof response.body.isOwner).toBe("boolean");
      expect(response.body.submissionEnabled).toBe(false);
      expect(response.text).not.toContain(users.patricia);
      expect(response.text).not.toContain("@example.com");
    },
  );
});
