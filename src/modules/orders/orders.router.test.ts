import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { HttpProblem, problemHandler } from "../../shared/http/problem.js";
import { createOrdersRouter } from "./orders.router.js";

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

function fakeService(overrides: Partial<Service> = {}): Service {
  const service = {
    createDraft: vi.fn(() => Promise.resolve({ ...order, items: [] })),
    getOrder: vi.fn(() => Promise.resolve({ ...order, items: [] })),
    replaceItems: vi.fn(() => Promise.resolve({ ...order, items: [] })),
    submitOrder: vi.fn(() => Promise.resolve({ kind: "accepted" as const })),
    ...overrides,
  };
  return service;
}

function appWith(
  service: Service,
  role: Role | undefined,
  user?: Record<string, unknown>,
  logError = vi.fn(),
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
  app.use("/orders", createOrdersRouter(service));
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
    expect(response.body).toEqual(order);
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

  it.each(["MANAGER", "FINANCE", "ADMIN"] as const)(
    "answers 403 for %s even with a bad id",
    async (role) => {
      const service = fakeService();

      const response = await request(appWith(service, role)).get(
        "/orders/not-a-uuid",
      );

      expect(response.status).toBe(403);
      expect(service.getOrder).not.toHaveBeenCalled();
    },
  );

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
      .mockResolvedValue({ kind: "accepted" });
    const service = { ...fakeService(), submitOrder };
    return { app: appWith(service, role), submitOrder };
  }

  it("answers 202 with SENDING and accepts a request without a body", async () => {
    const { app, submitOrder } = setup("SELLER");

    const response = await request(app).post(url);

    expect(response.status).toBe(202);
    expect(response.body).toEqual({ status: "SENDING" });
    expect(submitOrder).toHaveBeenCalledExactlyOnceWith(orderId, seller, {});
  });

  it("returns a safe 503 when order submission is not configured", async () => {
    const { createDraft, getOrder, replaceItems } = fakeService();
    const app = appWith({ createDraft, getOrder, replaceItems }, "SELLER");

    const response = await request(app).post(url);

    expect(response.status).toBe(503);
    expect(response.type).toBe("application/problem+json");
    expect(response.body).toMatchObject({
      status: 503,
      title: "Service Unavailable",
    });
  });

  it("passes the confirmation flag and quote from the request to the service", async () => {
    const { app, submitOrder } = setup("SELLER");

    const response = await request(app)
      .post(url)
      .set("Order-Price-Quote", priceQuote)
      .send({ confirmPrices: true });

    expect(response.status).toBe(202);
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
