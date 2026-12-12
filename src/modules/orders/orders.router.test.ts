import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { HttpProblem, problemHandler } from "../../shared/http/problem.js";
import { createOrdersRouter } from "./orders.router.js";
import {
  retryOrderConflictSchema,
  submitOrderConflictSchema,
} from "./orders.schemas.js";

type Service = Parameters<typeof createOrdersRouter>[0];
type Role = "SELLER" | "MANAGER" | "FINANCE" | "ADMIN";
interface SessionUser {
  id: string;
  email: string;
  role: Role;
}

const orderId = "22222222-2222-4222-8222-222222222222";

const order = {
  id: orderId,
  status: "DRAFT",
  customer: { code: "C0007", companyName: "Construtora Maracatu" },
  items: [],
  totalCents: 0,
  credit: { availableCents: 2_000_000, exceedsCents: 0 },
} as const;

const detail = {
  ...order,
  canReturnToDraft: false,
  credit: { ...order.credit, source: "synced" as const },
  items: [],
  erpOrderNumber: null,
  history: [],
  isOwner: true,
  submissionEnabled: false,
};

function fakeService(overrides: Partial<Service> = {}): Service {
  const service = {
    reviewImportedDraft: vi.fn(),
    returnToDraft: vi.fn(() => Promise.resolve({ status: "DRAFT" as const })),
    createDraft: vi.fn(() => Promise.resolve({ ...order, items: [] })),
    getOrder: vi.fn(() => Promise.resolve({ ...detail })),
    replaceItems: vi.fn(() => Promise.resolve({ ...order, items: [] })),
    listOrders: vi.fn(() =>
      Promise.resolve({ orders: [], page: 1, totalPages: 0 }),
    ),
    submitOrder: vi.fn(() =>
      Promise.resolve({
        kind: "sent" as const,
        erpOrderNumber: 70_001,
        valuesChanged: false,
      }),
    ),
    retryOrder: vi.fn(() =>
      Promise.resolve({
        kind: "sent" as const,
        erpOrderNumber: 70_001,
        valuesChanged: false,
      }),
    ),
    forwardOrder: vi.fn(() =>
      Promise.resolve({ status: "AWAITING_FINANCE" as const }),
    ),
    rejectOrder: vi.fn(() => Promise.resolve({ status: "REJECTED" as const })),
    approveOrder: vi.fn(() =>
      Promise.resolve({
        kind: "sent" as const,
        erpOrderNumber: 70_001,
        valuesChanged: false,
      }),
    ),
    ...overrides,
  };
  return service;
}

function appWith(
  service: Service,
  role: Role | undefined,
  user?: Record<string, unknown>,
  logError = vi.fn(),
  options?: Parameters<typeof createOrdersRouter>[1],
) {
  const app = express();
  app.use(express.json());
  app.use(
    (
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      Object.assign(req, { log: { error: logError } });
      res.locals.authenticatedUser =
        (user as SessionUser | undefined) ??
        (role === undefined
          ? undefined
          : { id: "user-1", email: "u@example.com", role });
      next();
    },
  );
  app.use("/orders", createOrdersRouter(service, options));
  app.use(problemHandler);
  return app;
}

describe("orders router POST /", () => {
  it("answers 201 with the draft and passes the session and the code", async () => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER"))
      .post("/orders")
      .send({ customerCode: "C0007" });

    expect(response.status).toBe(201);
    expect(response.body).toEqual(order);
    expect(service.createDraft).toHaveBeenCalledWith(
      { id: "user-1", role: "SELLER" },
      "C0007",
    );
  });

  it.each([
    { name: "missing code", body: {} },
    { name: "extra key", body: { customerCode: "C0007", discount: 10 } },
    { name: "empty code", body: { customerCode: "" } },
    { name: "65 characters", body: { customerCode: "x".repeat(65) } },
    { name: "a number", body: { customerCode: 7 } },
  ])("answers 400 for $name and does not create", async ({ body }) => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER"))
      .post("/orders")
      .send(body);

    expect(response.status).toBe(400);
    expect(response.type).toBe("application/problem+json");
    expect(service.createDraft).not.toHaveBeenCalled();
  });

  it.each(["MANAGER", "FINANCE", "ADMIN"] as const)(
    "answers 403 for %s even with an invalid body",
    async (role) => {
      const service = fakeService();

      const response = await request(appWith(service, role))
        .post("/orders")
        .send({ customerCode: "x", extra: true });

      expect(response.status).toBe(403);
      expect(service.createDraft).not.toHaveBeenCalled();
    },
  );

  it("answers 401 without a session", async () => {
    const response = await request(appWith(fakeService(), undefined))
      .post("/orders")
      .send({ customerCode: "C0007" });

    expect(response.status).toBe(401);
  });

  it("carries a 409 problem with its type and reasons", async () => {
    const service = fakeService({
      returnToDraft: vi.fn(() => Promise.resolve({ status: "DRAFT" as const })),
      createDraft: vi.fn(() =>
        Promise.reject(
          new HttpProblem(
            409,
            "Conflict",
            "The customer cannot get a new order.",
            "https://node-boilerplate.dev/problems/customer-not-eligible",
            { reasons: ["OVERDUE_RECEIVABLES"] },
          ),
        ),
      ),
    });

    const response = await request(appWith(service, "SELLER"))
      .post("/orders")
      .send({ customerCode: "C0007" });

    expect(response.status).toBe(409);
    expect(response.body.type).toBe(
      "https://node-boilerplate.dev/problems/customer-not-eligible",
    );
    expect(response.body.reasons).toEqual(["OVERDUE_RECEIVABLES"]);
  });

  it("answers 500 with a generic detail when the answer breaks its schema", async () => {
    const service = fakeService({
      returnToDraft: vi.fn(() => Promise.resolve({ status: "DRAFT" as const })),
      createDraft: vi.fn(() =>
        Promise.resolve({ ...order, items: [], totalCents: 1.5 }),
      ),
    });

    const response = await request(appWith(service, "SELLER"))
      .post("/orders")
      .send({ customerCode: "C0007" });

    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain("Maracatu");
  });
});

describe("orders router GET /:id", () => {
  it("answers 200 with the order and passes the session and the id", async () => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER")).get(
      `/orders/${orderId}`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual(detail);
    expect(service.getOrder).toHaveBeenCalledWith(
      { id: "user-1", role: "SELLER" },
      orderId,
    );
  });

  it("answers 400 for an id that is not a UUID", async () => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER")).get(
      "/orders/not-a-uuid",
    );

    expect(response.status).toBe(400);
    expect(service.getOrder).not.toHaveBeenCalled();
  });

  it.each(["MANAGER", "FINANCE"] as const)(
    "lets a %s read an order",
    async (role) => {
      const service = fakeService();

      const response = await request(appWith(service, role)).get(
        `/orders/${orderId}`,
      );

      expect(response.status).toBe(200);
      expect(service.getOrder).toHaveBeenCalledWith(
        { id: "user-1", role },
        orderId,
      );
    },
  );

  it("answers 403 for an ADMIN even with a bad id", async () => {
    const service = fakeService();

    const response = await request(appWith(service, "ADMIN")).get(
      "/orders/not-a-uuid",
    );

    expect(response.status).toBe(403);
    expect(service.getOrder).not.toHaveBeenCalled();
  });

  it("sends a null credit and only the name and role of who changed the status", async () => {
    const entry = {
      fromStatus: null,
      toStatus: "DRAFT" as const,
      changedAt: "2026-11-27T13:00:00.000Z",
      note: null,
    };
    const changedBy = { name: "Patrícia Lins", role: "SELLER" as const };
    const service = fakeService({
      getOrder: vi.fn(() =>
        Promise.resolve({
          ...detail,
          credit: null,
          history: [
            {
              ...entry,
              changedBy: { ...changedBy, email: "patricia@example.com" },
            },
          ],
        }),
      ),
    });

    const response = await request(appWith(service, "SELLER")).get(
      `/orders/${orderId}`,
    );

    expect(response.status).toBe(200);
    expect(response.body.credit).toBeNull();
    expect(response.body.history).toEqual([{ ...entry, changedBy }]);
  });

  it("never sends the creator of the order", async () => {
    const service = fakeService({
      getOrder: vi.fn(() =>
        Promise.resolve({ ...detail, createdByUserId: "user-patricia" }),
      ),
    });

    const response = await request(appWith(service, "SELLER")).get(
      `/orders/${orderId}`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual(detail);
  });

  it("answers 500 for a detail without isOwner", async () => {
    // A deliberate cast: the type must keep requiring the field.
    const incomplete: Record<string, unknown> = { ...detail };
    delete incomplete.isOwner;
    const service = fakeService({
      getOrder: vi.fn(() =>
        Promise.resolve(
          incomplete as unknown as Awaited<ReturnType<Service["getOrder"]>>,
        ),
      ),
    });

    const response = await request(appWith(service, "SELLER")).get(
      `/orders/${orderId}`,
    );

    expect(response.status).toBe(500);
    expect(response.body.detail).toBe("An unexpected error occurred.");
  });

  it("sends submissionEnabled as the service answers it", async () => {
    const service = fakeService({
      getOrder: vi.fn(() =>
        Promise.resolve({ ...detail, submissionEnabled: true }),
      ),
    });

    const response = await request(appWith(service, "MANAGER")).get(
      `/orders/${orderId}`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ...detail, submissionEnabled: true });
  });

  it("answers 500 for a detail without submissionEnabled", async () => {
    // A deliberate cast: the type must keep requiring the field.
    const incomplete: Record<string, unknown> = { ...detail };
    delete incomplete.submissionEnabled;
    const service = fakeService({
      getOrder: vi.fn(() =>
        Promise.resolve(
          incomplete as unknown as Awaited<ReturnType<Service["getOrder"]>>,
        ),
      ),
    });

    const response = await request(appWith(service, "SELLER")).get(
      `/orders/${orderId}`,
    );

    expect(response.status).toBe(500);
    expect(response.body.detail).toBe("An unexpected error occurred.");
  });

  it("answers 401 without a session", async () => {
    const response = await request(appWith(fakeService(), undefined)).get(
      `/orders/${orderId}`,
    );

    expect(response.status).toBe(401);
  });

  it("carries the problem of the service", async () => {
    const service = fakeService({
      getOrder: vi.fn(() =>
        Promise.reject(
          new HttpProblem(404, "Not Found", "Order was not found."),
        ),
      ),
    });

    const response = await request(appWith(service, "SELLER")).get(
      `/orders/${orderId}`,
    );

    expect(response.status).toBe(404);
  });
});

describe("orders router PUT /:id/items", () => {
  const url = `/orders/${orderId}/items`;
  const line = { productCode: "P00012", quantity: 5 };

  it("answers 200 with the order and passes the session, the id and the items", async () => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER"))
      .put(url)
      .send({ items: [line] });

    expect(response.status).toBe(200);
    expect(response.body).toEqual(order);
    expect(service.replaceItems).toHaveBeenCalledWith(
      { id: "user-1", role: "SELLER" },
      orderId,
      [line],
    );
  });

  it.each([
    { name: "an empty list", items: [] },
    { name: "quantity 1", items: [{ ...line, quantity: 1 }] },
    { name: "quantity 9,999", items: [{ ...line, quantity: 9999 }] },
    {
      name: "50 items",
      items: Array.from({ length: 50 }, (_, index) => ({
        productCode: `P${String(index)}`,
        quantity: 1,
      })),
    },
  ])("accepts $name", async ({ items }) => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER"))
      .put(url)
      .send({ items });

    expect(response.status).toBe(200);
    expect(service.replaceItems).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "quantity 0", body: { items: [{ ...line, quantity: 0 }] } },
    { name: "quantity -1", body: { items: [{ ...line, quantity: -1 }] } },
    { name: "quantity 1.5", body: { items: [{ ...line, quantity: 1.5 }] } },
    { name: "quantity as text", body: { items: [{ ...line, quantity: "3" }] } },
    {
      name: "quantity 10,000",
      body: { items: [{ ...line, quantity: 10_000 }] },
    },
    { name: "missing items", body: {} },
    {
      name: "51 items",
      body: {
        items: Array.from({ length: 51 }, (_, index) => ({
          productCode: `P${String(index)}`,
          quantity: 1,
        })),
      },
    },
    {
      name: "empty product code",
      body: { items: [{ ...line, productCode: "" }] },
    },
    {
      name: "65-character product code",
      body: { items: [{ ...line, productCode: "x".repeat(65) }] },
    },
    {
      name: "numeric product code",
      body: { items: [{ ...line, productCode: 12 }] },
    },
    ...[
      "unitPriceCents",
      "priceCents",
      "subtotalCents",
      "totalCents",
      "discount",
    ].flatMap((key) => [
      { name: `${key} in an item`, body: { items: [{ ...line, [key]: 1 }] } },
      { name: `${key} at the top level`, body: { items: [line], [key]: 1 } },
    ]),
  ])("answers 400 for $name and does not replace", async ({ body }) => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER"))
      .put(url)
      .send(body);

    expect(response.status).toBe(400);
    expect(response.type).toBe("application/problem+json");
    expect(service.replaceItems).not.toHaveBeenCalled();
  });

  it("answers 400 for an id that is not a UUID", async () => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER"))
      .put("/orders/not-a-uuid/items")
      .send({ items: [] });

    expect(response.status).toBe(400);
    expect(service.replaceItems).not.toHaveBeenCalled();
  });

  it.each(["MANAGER", "FINANCE", "ADMIN"] as const)(
    "answers 403 for %s even with an invalid body",
    async (role) => {
      const service = fakeService();

      const response = await request(appWith(service, role))
        .put("/orders/not-a-uuid/items")
        .send({ nope: true });

      expect(response.status).toBe(403);
      expect(service.replaceItems).not.toHaveBeenCalled();
    },
  );

  it("answers 401 without a session", async () => {
    const response = await request(appWith(fakeService(), undefined))
      .put(url)
      .send({ items: [] });

    expect(response.status).toBe(401);
  });
});

describe("orders router POST /:id/submit", () => {
  const url = `/orders/${orderId}/submit`;
  const seller = { id: "user-1", role: "SELLER" };
  const priceQuote = "a".repeat(43);
  const blocked = {
    kind: "blocked" as const,
    reasons: ["CREDIT_LIMIT" as const, "OVERDUE_RECEIVABLES" as const],
    credit: {
      availableCents: 2_500_000,
      totalCents: 2_680_000,
      exceedsCents: 180_000,
    },
  };
  const changed = {
    kind: "prices_changed" as const,
    items: [
      {
        productCode: "P00012",
        oldUnitPriceCents: 1_890,
        newUnitPriceCents: 1_940,
      },
    ],
    newTotalCents: 1_940,
    quote: priceQuote,
  };
  function setup(role: Role | undefined) {
    const submitOrder = vi
      .fn<NonNullable<Service["submitOrder"]>>()
      .mockResolvedValue({
        kind: "sent",
        erpOrderNumber: 70_001,
        valuesChanged: false,
      });
    const service = { ...fakeService(), submitOrder };
    return { app: appWith(service, role), submitOrder };
  }

  it("tells that the ERP applied other values (D67)", async () => {
    const { app, submitOrder } = setup("SELLER");
    submitOrder.mockResolvedValue({
      kind: "sent",
      erpOrderNumber: 70_001,
      valuesChanged: true,
    });

    const response = await request(app)
      .post(`/orders/${orderId}/submit`)
      .expect(200);

    expect(response.body).toEqual({
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: true,
    });
  });

  it("answers 200 with the ERP number and accepts a request without a body", async () => {
    const { app, submitOrder } = setup("SELLER");

    const response = await request(app).post(url);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    expect(submitOrder).toHaveBeenCalledExactlyOnceWith(orderId, seller, {});
  });

  it("returns a safe 503 when order submission is not configured", async () => {
    const fake = fakeService();
    const { createDraft, forwardOrder, getOrder, listOrders } = fake;
    const { rejectOrder, replaceItems, returnToDraft } = fake;
    const { reviewImportedDraft } = fake;
    const app = appWith(
      {
        createDraft,
        forwardOrder,
        getOrder,
        listOrders,
        rejectOrder,
        replaceItems,
        returnToDraft,
        reviewImportedDraft,
      },
      "SELLER",
    );

    const response = await request(app).post(url);

    expect(response.status).toBe(503);
    expect(response.type).toBe("application/problem+json");
    expect(response.body).toMatchObject({
      status: 503,
      title: "Service Unavailable",
      detail: "O envio do pedido está temporariamente indisponível.",
    });
  });

  it("passes the confirmation flag and quote from the request to the service", async () => {
    const { app, submitOrder } = setup("SELLER");

    const response = await request(app)
      .post(url)
      .set("Order-Price-Quote", priceQuote)
      .send({ confirmPrices: true });

    expect(response.status).toBe(200);
    expect(submitOrder).toHaveBeenCalledExactlyOnceWith(orderId, seller, {
      confirmPrices: true,
      priceQuote,
    });
  });

  it.each([
    { name: "an invalid UUID", path: "/orders/not-a-uuid/submit", body: {} },
    {
      name: "a string confirmation",
      path: url,
      body: { confirmPrices: "true" },
    },
    {
      name: "a string review confirmation",
      path: url,
      body: { reviewConfirmed: "true" },
    },
    {
      name: "a null review confirmation",
      path: url,
      body: { reviewConfirmed: null },
    },
    { name: "a supplied price", path: url, body: { unitPriceCents: 1 } },
    { name: "a supplied total", path: url, body: { totalCents: 1 } },
    { name: "a supplied discount", path: url, body: { discount: 1 } },
  ])("refuses $name before calling the service", async ({ path, body }) => {
    const { app, submitOrder } = setup("SELLER");

    const response = await request(app).post(path).send(body);

    expect(response.status).toBe(400);
    expect(response.type).toBe("application/problem+json");
    expect(submitOrder).not.toHaveBeenCalled();
  });

  it.each([
    { role: undefined, status: 401 },
    { role: "MANAGER", status: 403 },
    { role: "FINANCE", status: 403 },
    { role: "ADMIN", status: 403 },
  ] as const)(
    "answers $status to role $role before validating input",
    async ({ role, status }) => {
      const { app, submitOrder } = setup(role);

      const response = await request(app)
        .post("/orders/not-a-uuid/submit")
        .send({ confirmPrices: "true" });

      expect(response.status).toBe(status);
      expect(response.type).toBe("application/problem+json");
      expect(submitOrder).not.toHaveBeenCalled();
    },
  );

  it("returns all blocking reasons and the exact credit figures in a problem", async () => {
    const { app, submitOrder } = setup("SELLER");
    submitOrder.mockResolvedValue(blocked);

    const response = await request(app)
      .post(url)
      .send({ confirmPrices: false });

    expect(response.status).toBe(409);
    expect(response.type).toBe("application/problem+json");
    expect(response.body).toMatchObject({
      type: "https://node-boilerplate.dev/problems/order-submit-blocked",
      status: 409,
      reasons: blocked.reasons,
      credit: blocked.credit,
    });
    expect(response.headers).not.toHaveProperty("order-price-quote");
    expect(submitOrder).toHaveBeenCalledExactlyOnceWith(orderId, seller, {
      confirmPrices: false,
    });
  });

  // 27.8 (D48): a customer missing in the ERP is the blocked 409 with
  // credit null, a member of its own in the published union.
  it("returns the CUSTOMER_NOT_FOUND block with a null credit", async () => {
    const { app, submitOrder } = setup("SELLER");
    submitOrder.mockResolvedValue({
      kind: "blocked",
      reasons: ["CUSTOMER_NOT_FOUND"],
      credit: null,
    });

    const response = await request(app).post(url);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      type: "https://node-boilerplate.dev/problems/order-submit-blocked",
      status: 409,
      reasons: ["CUSTOMER_NOT_FOUND"],
      credit: null,
    });
    expect(submitOrderConflictSchema.safeParse(response.body).success).toBe(
      true,
    );
  });

  it("refuses CUSTOMER_NOT_FOUND mixed with another reason or with credit figures", async () => {
    const { app, submitOrder } = setup("SELLER");
    for (const result of [
      {
        kind: "blocked",
        reasons: ["CUSTOMER_NOT_FOUND", "CREDIT_LIMIT"],
        credit: null,
      },
      {
        kind: "blocked",
        reasons: ["CUSTOMER_NOT_FOUND"],
        credit: blocked.credit,
      },
      { kind: "blocked", reasons: ["CREDIT_LIMIT"], credit: null },
    ]) {
      submitOrder.mockResolvedValue(result as never);

      const response = await request(app).post(url);

      expect(response.status).toBe(500);
    }
  });

  // 27.9 (D34): the limiter runs after the role check and before the body.
  it("runs the submission limiter after the role check and before the service", async () => {
    const submitLimiter = vi.fn<express.RequestHandler>(
      (_request, _response, next) => {
        next(new HttpProblem(429, "Too Many Requests", "Limited."));
      },
    );
    const service = fakeService();
    const seller = appWith(service, "SELLER", undefined, vi.fn(), {
      submitLimiter,
    });
    const manager = appWith(service, "MANAGER", undefined, vi.fn(), {
      submitLimiter,
    });

    await request(manager).post(url).expect(403);
    expect(submitLimiter).not.toHaveBeenCalled();
    const response = await request(seller)
      .post(url)
      .send({ confirmPrices: "not a boolean" });
    expect(response.status).toBe(429);
    expect(submitLimiter).toHaveBeenCalledOnce();
    expect(service.submitOrder).not.toHaveBeenCalled();
  });

  it("returns a distinct price problem and the quote in its response header", async () => {
    const { app, submitOrder } = setup("SELLER");
    submitOrder.mockResolvedValue(changed);

    const response = await request(app).post(url).send({});

    expect(response.status).toBe(409);
    expect(response.type).toBe("application/problem+json");
    expect(response.body).toMatchObject({
      type: "https://node-boilerplate.dev/problems/order-prices-changed",
      status: 409,
      items: changed.items,
      newTotalCents: changed.newTotalCents,
    });
    expect(response.body).not.toHaveProperty("quote");
    expect(response.headers).toHaveProperty("order-price-quote", priceQuote);
  });

  it.each([
    { status: 403, title: "Forbidden", problem: "about:blank" },
    { status: 404, title: "Not Found", problem: "about:blank" },
    {
      status: 409,
      title: "Conflict",
      problem: "https://node-boilerplate.dev/problems/order-not-draft",
    },
    { status: 422, title: "Unprocessable Content", problem: "about:blank" },
    { status: 503, title: "Service Unavailable", problem: "about:blank" },
  ])(
    "preserves the submit service's safe $status problem",
    async ({ status, title, problem }) => {
      const { app, submitOrder } = setup("SELLER");
      submitOrder.mockRejectedValue(
        new HttpProblem(status, title, "Submission cannot proceed.", problem),
      );

      const response = await request(app).post(url);

      expect(response.status).toBe(status);
      expect(response.type).toBe("application/problem+json");
      expect(response.body).toMatchObject({
        type: problem,
        status,
        detail: "Submission cannot proceed.",
      });
      expect(submitOrder).toHaveBeenCalledOnce();
    },
  );
});

describe("orders router session", () => {
  it.each([
    {
      name: "create",
      call: (app: express.Express) =>
        request(app).post("/orders").send({ customerCode: "C0007" }),
    },
    {
      name: "read",
      call: (app: express.Express) => request(app).get(`/orders/${orderId}`),
    },
    {
      name: "replace",
      call: (app: express.Express) =>
        request(app).put(`/orders/${orderId}/items`).send({ items: [] }),
    },
  ])(
    "answers a generic 500 on the $name route, logs once and does not call the service when the session has no id",
    async ({ call }) => {
      const service = fakeService();
      const logError = vi.fn();
      const sessionWithoutId = { email: "u@example.com", role: "SELLER" };

      const response = await call(
        appWith(service, undefined, sessionWithoutId, logError),
      );

      expect(response.status).toBe(500);
      expect(response.body.detail).toBe("An unexpected error occurred.");
      expect(service.createDraft).not.toHaveBeenCalled();
      expect(service.getOrder).not.toHaveBeenCalled();
      expect(service.replaceItems).not.toHaveBeenCalled();
      expect(logError).toHaveBeenCalledTimes(1);
    },
  );
});

describe("orders router GET /", () => {
  const get = (service: Service, role: Role | undefined, query: string) =>
    request(appWith(service, role)).get(`/orders${query}`);

  it("passes the session and the parsed filters, ignoring undeclared keys", async () => {
    const service = fakeService();

    const response = await get(
      service,
      "MANAGER",
      "?customer=C0007&status=SENT&page=3&extra=1",
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ orders: [], page: 1, totalPages: 0 });
    expect(service.listOrders).toHaveBeenCalledWith(
      { id: "user-1", role: "MANAGER" },
      { customer: "C0007", status: "SENT", page: 3 },
    );
  });

  it.each(["MANAGER", "FINANCE"] as const)(
    "accepts the seller filter from %s",
    async (role) => {
      const service = fakeService();

      const response = await get(service, role, "?seller=Juliana%20Freitas");

      expect(response.status).toBe(200);
      expect(service.listOrders).toHaveBeenCalledWith(
        { id: "user-1", role },
        { seller: "Juliana Freitas", page: 1 },
      );
    },
  );

  it.each(["Juliana%20Freitas", "Patr%C3%ADcia%20Lins"])(
    "answers 400 to a SELLER sending seller=%s without calling the service",
    async (seller) => {
      const service = fakeService();

      const response = await get(service, "SELLER", `?seller=${seller}`);

      expect(response.status).toBe(400);
      expect(response.type).toBe("application/problem+json");
      expect(service.listOrders).not.toHaveBeenCalled();
    },
  );

  it.each([
    "status=ENVIADO",
    "status=sent",
    "status=SENT&status=DRAFT",
    "page=0",
    "page=-1",
    "page=1.5",
    "page=abc",
    "page=100001",
    "customer=",
    `customer=${"x".repeat(65)}`,
    "seller=",
    `seller=${"x".repeat(101)}`,
  ])("answers 400 with errors for %s", async (query) => {
    const service = fakeService();

    const response = await get(service, "MANAGER", `?${query}`);

    expect(response.status).toBe(400);
    expect(response.body.errors).toEqual(expect.any(Array));
    expect(service.listOrders).not.toHaveBeenCalled();
  });

  it.each([
    "page=100000",
    `customer=${"x".repeat(64)}`,
    `seller=${"x".repeat(100)}`,
  ])("accepts the limit %s", async (query) => {
    const response = await get(fakeService(), "MANAGER", `?${query}`);

    expect(response.status).toBe(200);
  });

  it("answers 403 to an ADMIN even with an invalid filter, and 401 without a session", async () => {
    const service = fakeService();

    expect((await get(service, "ADMIN", "?status=ENVIADO")).status).toBe(403);
    expect((await get(service, undefined, "")).status).toBe(401);
    expect(service.listOrders).not.toHaveBeenCalled();
  });

  it("answers 500 with a generic detail when the list breaks its contract", async () => {
    const service = fakeService({
      listOrders: vi.fn(() =>
        Promise.resolve({ orders: [], page: 0, totalPages: -1 }),
      ),
    });

    const response = await get(service, "MANAGER", "");

    expect(response.status).toBe(500);
    expect(response.body.detail).toBe("An unexpected error occurred.");
  });
});

describe("orders router POST /:id/retry", () => {
  const url = `/orders/${orderId}/retry`;
  const seller = { id: "user-1", role: "SELLER" };

  it("answers 200 with the ERP number for a request without a body", async () => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER")).post(url);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    expect(service.retryOrder).toHaveBeenCalledExactlyOnceWith(orderId, seller);
  });

  it("accepts an empty object", async () => {
    await request(appWith(fakeService(), "SELLER"))
      .post(url)
      .send({})
      .expect(200);
  });

  it.each([
    { name: "an invalid UUID", path: "/orders/not-a-uuid/retry", body: {} },
    { name: "a confirmation", path: url, body: { confirmPrices: true } },
    { name: "items", path: url, body: { items: [] } },
  ])("refuses $name before calling the service", async ({ path, body }) => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER"))
      .post(path)
      .send(body);

    expect(response.status).toBe(400);
    expect(response.type).toBe("application/problem+json");
    expect(service.retryOrder).not.toHaveBeenCalled();
  });

  it("refuses a body that is not JSON with 415", async () => {
    const service = fakeService();

    await request(appWith(service, "SELLER"))
      .post(url)
      .set("Content-Type", "text/plain")
      .send("again")
      .expect(415);
    expect(service.retryOrder).not.toHaveBeenCalled();
  });

  it.each([
    { role: undefined, status: 401 },
    { role: "MANAGER", status: 403 },
    { role: "FINANCE", status: 403 },
    { role: "ADMIN", status: 403 },
  ] as const)("answers $status to role $role", async ({ role, status }) => {
    const service = fakeService();

    await request(appWith(service, role))
      .post("/orders/not-a-uuid/retry")
      .expect(status);
    expect(service.retryOrder).not.toHaveBeenCalled();
  });

  it("shares the limiter of the submission", async () => {
    const submitLimiter = vi.fn<express.RequestHandler>(
      (_request, _response, next) => {
        next(new HttpProblem(429, "Too Many Requests", "Limited."));
      },
    );
    const service = fakeService();
    const app = appWith(service, "SELLER", undefined, vi.fn(), {
      submitLimiter,
    });

    await request(app).post(url).expect(429);
    await request(app).post(`/orders/${orderId}/submit`).expect(429);
    expect(submitLimiter).toHaveBeenCalledTimes(2);
    expect(service.retryOrder).not.toHaveBeenCalled();
  });

  it.each(["order-being-sent", "order-not-retryable"])(
    "publishes the %s conflict as a member of the 409 union",
    async (name) => {
      const type = `https://node-boilerplate.dev/problems/${name}`;
      const service = fakeService({
        retryOrder: vi.fn(() =>
          Promise.reject(new HttpProblem(409, "Conflict", "Conflict.", type)),
        ),
      });

      const response = await request(appWith(service, "SELLER"))
        .post(url)
        .expect(409);

      expect(response.body).toMatchObject({ type });
      expect(retryOrderConflictSchema.safeParse(response.body).success).toBe(
        true,
      );
    },
  );
});

describe("orders router POST /:id/forward", () => {
  const url = `/orders/${orderId}/forward`;
  const seller = { id: "user-1", role: "SELLER" };
  const justification = "Paga os títulos na sexta";

  it("passes the session and the trimmed justification", async () => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER"))
      .post(url)
      .send({ justification: `  ${justification}  ` });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "AWAITING_FINANCE" });
    expect(service.forwardOrder).toHaveBeenCalledExactlyOnceWith(
      orderId,
      seller,
      justification,
    );
  });

  it.each([
    { name: "an invalid UUID", path: "/orders/not-a-uuid/forward", body: {} },
    { name: "a short justification", path: url, body: { justification: "a" } },
    {
      name: "a total",
      path: url,
      body: { justification, totalCents: 1 },
    },
  ])("refuses $name before calling the service", async ({ path, body }) => {
    const service = fakeService();

    const response = await request(appWith(service, "SELLER"))
      .post(path)
      .send(body);

    expect(response.status).toBe(400);
    expect(response.type).toBe("application/problem+json");
    expect(service.forwardOrder).not.toHaveBeenCalled();
  });

  it("refuses a body that is not JSON with 415", async () => {
    const service = fakeService();

    await request(appWith(service, "SELLER"))
      .post(url)
      .set("Content-Type", "text/plain")
      .send(justification)
      .expect(415);
    expect(service.forwardOrder).not.toHaveBeenCalled();
  });

  it.each([
    { role: undefined, status: 401 },
    { role: "MANAGER", status: 403 },
    { role: "FINANCE", status: 403 },
    { role: "ADMIN", status: 403 },
  ] as const)("answers $status to role $role", async ({ role, status }) => {
    const service = fakeService();

    await request(appWith(service, role))
      .post("/orders/not-a-uuid/forward")
      .expect(status);
    expect(service.forwardOrder).not.toHaveBeenCalled();
  });
});

describe("orders router POST /:id/reject", () => {
  const url = `/orders/${orderId}/reject`;
  const reason = "Acordo vencido";

  it.each(["FINANCE", "MANAGER"] as const)(
    "passes the %s session and the trimmed reason",
    async (role) => {
      const service = fakeService();

      const response = await request(appWith(service, role))
        .post(url)
        .send({ reason: `  ${reason}  ` });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: "REJECTED" });
      expect(service.rejectOrder).toHaveBeenCalledExactlyOnceWith(
        orderId,
        { id: "user-1", role },
        reason,
      );
    },
  );

  it.each([
    { name: "an invalid UUID", path: "/orders/not-a-uuid/reject", body: {} },
    { name: "a short reason", path: url, body: { reason: "a" } },
    { name: "a total", path: url, body: { reason, totalCents: 1 } },
  ])("refuses $name before calling the service", async ({ path, body }) => {
    const service = fakeService();

    const response = await request(appWith(service, "FINANCE"))
      .post(path)
      .send(body);

    expect(response.status).toBe(400);
    expect(response.type).toBe("application/problem+json");
    expect(service.rejectOrder).not.toHaveBeenCalled();
  });

  it("refuses a body that is not JSON with 415", async () => {
    const service = fakeService();

    await request(appWith(service, "FINANCE"))
      .post(url)
      .set("Content-Type", "text/plain")
      .send(reason)
      .expect(415);
    expect(service.rejectOrder).not.toHaveBeenCalled();
  });

  it.each([
    { role: undefined, status: 401 },
    { role: "SELLER", status: 403 },
    { role: "ADMIN", status: 403 },
  ] as const)("answers $status to role $role", async ({ role, status }) => {
    const service = fakeService();

    await request(appWith(service, role))
      .post("/orders/not-a-uuid/reject")
      .expect(status);
    expect(service.rejectOrder).not.toHaveBeenCalled();
  });
});

describe("orders router POST /:id/approve", () => {
  const url = `/orders/${orderId}/approve`;

  it.each([
    { name: "no body", body: undefined, authorizedBy: undefined },
    { name: "an empty object", body: {}, authorizedBy: undefined },
    {
      name: "who authorized",
      body: { authorizedBy: "  Diretoria  " },
      authorizedBy: "Diretoria",
    },
  ])("answers 200 for $name", async ({ body, authorizedBy }) => {
    const service = fakeService();
    const call = request(appWith(service, "FINANCE")).post(url);

    const response = await (body === undefined ? call : call.send(body));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "SENT",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });
    expect(service.approveOrder).toHaveBeenCalledExactlyOnceWith(
      orderId,
      { id: "user-1", role: "FINANCE" },
      authorizedBy,
    );
  });

  it.each([
    { name: "an invalid UUID", path: "/orders/not-a-uuid/approve", body: {} },
    { name: "an empty text", path: url, body: { authorizedBy: " " } },
    { name: "a total", path: url, body: { totalCents: 1 } },
  ])("refuses $name before calling the service", async ({ path, body }) => {
    const service = fakeService();

    const response = await request(appWith(service, "MANAGER"))
      .post(path)
      .send(body);

    expect(response.status).toBe(400);
    expect(response.type).toBe("application/problem+json");
    expect(service.approveOrder).not.toHaveBeenCalled();
  });

  it("refuses a body that is not JSON with 415", async () => {
    const service = fakeService();

    await request(appWith(service, "FINANCE"))
      .post(url)
      .set("Content-Type", "text/plain")
      .send("Diretoria")
      .expect(415);
    expect(service.approveOrder).not.toHaveBeenCalled();
  });

  it.each([
    { role: undefined, status: 401 },
    { role: "SELLER", status: 403 },
    { role: "ADMIN", status: 403 },
  ] as const)("answers $status to role $role", async ({ role, status }) => {
    const service = fakeService();

    await request(appWith(service, role))
      .post("/orders/not-a-uuid/approve")
      .expect(status);
    expect(service.approveOrder).not.toHaveBeenCalled();
  });

  it("goes through the limiter of the submission, after the role", async () => {
    const submitLimiter = vi.fn<express.RequestHandler>(
      (_request, _response, next) => {
        next(new HttpProblem(429, "Too Many Requests", "Limited."));
      },
    );
    const service = fakeService();
    const as = (role: Role) =>
      appWith(service, role, undefined, vi.fn(), { submitLimiter });

    await request(as("ADMIN")).post(url).expect(403);
    await request(as("FINANCE")).post(url).expect(429);
    expect(submitLimiter).toHaveBeenCalledOnce();
    expect(service.approveOrder).not.toHaveBeenCalled();
  });
});

describe("POST /orders/:id/back-to-draft", () => {
  it("validates an empty request and sends the validated draft result", async () => {
    const service = fakeService();
    const app = appWith(service, "SELLER");
    const path = `/orders/${orderId}/back-to-draft`;

    expect((await request(app).post(path).send({ extra: true })).status).toBe(
      400,
    );
    expect(service.returnToDraft).not.toHaveBeenCalled();
    const result = await request(app).post(path);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ status: "DRAFT" });
    expect(service.returnToDraft).toHaveBeenCalledExactlyOnceWith(orderId, {
      id: "user-1",
      role: "SELLER",
    });
  });
});
