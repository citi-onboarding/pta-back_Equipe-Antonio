import { describe, expect, it, vi } from "vitest";

import { HttpProblem } from "../../shared/http/problem.js";
import { createOrdersService } from "./orders.service.js";
import type {
  OrderCustomer,
  OrdersRepository,
  ProductForOrder,
  StoredOrder,
  StoredOrderDetail,
} from "./orders.service.js";

const now = () => new Date("2026-11-29T15:00:00Z");
const seller = { id: "user-patricia", role: "SELLER" } as const;

function customer(overrides: Partial<OrderCustomer> = {}): OrderCustomer {
  return {
    code: "C0007",
    companyName: "Construtora Maracatu",
    sellerCode: "Patrícia Lins",
    status: "ATIVO",
    creditLimitCents: 2_000_000,
    ...overrides,
  };
}

function storedOrder(overrides: Partial<StoredOrder> = {}): StoredOrder {
  return {
    id: "order-1",
    status: "DRAFT",
    customerCode: "C0007",
    createdByUserId: "user-patricia",
    totalCents: 0,
    items: [],
    ...overrides,
  };
}

function visibleOrder(
  overrides: Partial<StoredOrderDetail> = {},
): StoredOrderDetail {
  return {
    id: "order-1",
    status: "DRAFT",
    totalCents: 0,
    items: [],
    customer: customer(),
    history: [],
    ...overrides,
  };
}

function product(
  code: string,
  overrides: Partial<ProductForOrder> = {},
): ProductForOrder {
  return {
    code,
    description: `Produto ${code}`,
    unit: "UN",
    listPriceCents: 1890,
    active: true,
    ...overrides,
  };
}

function fakeRepository(
  overrides: Partial<OrdersRepository> = {},
): OrdersRepository {
  return {
    findSellerCode: vi.fn(() => Promise.resolve("Patrícia Lins")),
    findCustomer: vi.fn(() => Promise.resolve(customer())),
    customerExists: vi.fn(() => Promise.resolve(true)),
    listUnpaidReceivables: vi.fn(() => Promise.resolve([])),
    createDraft: vi.fn(() => Promise.resolve({ id: "order-1" })),
    findOrder: vi.fn(() => Promise.resolve(storedOrder())),
    findProducts: vi.fn((codes: string[]) =>
      Promise.resolve(codes.map((code) => product(code))),
    ),
    replaceItems: vi.fn(() => Promise.resolve(true)),
    listOrders: vi.fn(() => Promise.resolve({ orders: [], count: 0 })),
    findVisibleOrder: vi.fn(() => Promise.resolve(visibleOrder())),
    ...overrides,
  };
}

async function rejection(promise: Promise<unknown>): Promise<HttpProblem> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpProblem) return error;
    throw error;
  }
  throw new Error("Expected the call to be rejected.");
}

describe("orders service createDraft", () => {
  it("creates an empty draft for an eligible customer of the portfolio", async () => {
    const repository = fakeRepository({
      listUnpaidReceivables: vi.fn(() =>
        Promise.resolve([
          { number: 1, amountCents: 500_000, dueOn: "2026-12-20" },
        ]),
      ),
    });

    const order = await createOrdersService(repository, now).createDraft(
      seller,
      "C0007",
    );

    expect(order).toEqual({
      id: "order-1",
      status: "DRAFT",
      customer: { code: "C0007", companyName: "Construtora Maracatu" },
      items: [],
      totalCents: 0,
      credit: { availableCents: 1_500_000, exceedsCents: 0 },
    });
    expect(repository.findCustomer).toHaveBeenCalledWith(
      "C0007",
      "Patrícia Lins",
    );
    expect(repository.createDraft).toHaveBeenCalledWith({
      customerCode: "C0007",
      createdByUserId: "user-patricia",
      sellerCode: "Patrícia Lins",
      createdAt: now(),
    });
  });

  it("refuses a seller without a seller code, even for an unknown customer", async () => {
    const repository = fakeRepository({
      findSellerCode: vi.fn(() => Promise.resolve(null)),
      customerExists: vi.fn(() => Promise.resolve(false)),
    });

    const problem = await rejection(
      createOrdersService(repository, now).createDraft(seller, "C9999"),
    );

    expect(problem.status).toBe(403);
    expect(repository.createDraft).not.toHaveBeenCalled();
  });

  it.each(["MANAGER", "FINANCE", "ADMIN"] as const)(
    "refuses a %s without reading anything",
    async (role) => {
      const repository = fakeRepository();

      const problem = await rejection(
        createOrdersService(repository, now).createDraft(
          { id: "user-x", role },
          "C0007",
        ),
      );

      expect(problem.status).toBe(403);
      expect(repository.findSellerCode).not.toHaveBeenCalled();
      expect(repository.createDraft).not.toHaveBeenCalled();
    },
  );

  it("answers 403 for a customer of another portfolio and 404 for an unknown one", async () => {
    const other = fakeRepository({
      findCustomer: vi.fn(() => Promise.resolve(null)),
      customerExists: vi.fn(() => Promise.resolve(true)),
    });
    const unknown = fakeRepository({
      findCustomer: vi.fn(() => Promise.resolve(null)),
      customerExists: vi.fn(() => Promise.resolve(false)),
    });

    const forbidden = await rejection(
      createOrdersService(other, now).createDraft(seller, "C0008"),
    );
    const missing = await rejection(
      createOrdersService(unknown, now).createDraft(seller, "C9999"),
    );

    expect(forbidden.status).toBe(403);
    expect(missing.status).toBe(404);
    expect(other.createDraft).not.toHaveBeenCalled();
    expect(unknown.createDraft).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "overdue receivables, with credit left",
      status: "ATIVO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES"],
    },
    {
      name: "a blocked customer",
      status: "BLOQUEADO",
      overdue: false,
      reasons: ["CUSTOMER_BLOCKED"],
    },
    {
      name: "an inactive customer",
      status: "INATIVO",
      overdue: false,
      reasons: ["CUSTOMER_INACTIVE"],
    },
    {
      name: "a blocked and overdue customer",
      status: "BLOQUEADO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES", "CUSTOMER_BLOCKED"],
    },
  ] as const)(
    "answers 409 customer-not-eligible with the reasons for $name",
    async ({ status, overdue, reasons }) => {
      const repository = fakeRepository({
        findCustomer: vi.fn(() => Promise.resolve(customer({ status }))),
        listUnpaidReceivables: vi.fn(() =>
          Promise.resolve(
            overdue
              ? [{ number: 3, amountCents: 100, dueOn: "2026-11-17" }]
              : [],
          ),
        ),
      });

      const problem = await rejection(
        createOrdersService(repository, now).createDraft(seller, "C0007"),
      );

      expect(problem.status).toBe(409);
      expect(problem.type).toBe(
        "https://node-boilerplate.dev/problems/customer-not-eligible",
      );
      expect(problem.extensions).toEqual({ reasons });
      expect(repository.createDraft).not.toHaveBeenCalled();
    },
  );

  it("keeps a negative available credit and counts it in exceedsCents", async () => {
    // exceedsCents = max(0, total - available); a new draft has total 0.
    const repository = fakeRepository({
      findCustomer: vi.fn(() =>
        Promise.resolve(customer({ creditLimitCents: 100 })),
      ),
      listUnpaidReceivables: vi.fn(() =>
        Promise.resolve([{ number: 1, amountCents: 150, dueOn: "2026-12-30" }]),
      ),
    });

    const order = await createOrdersService(repository, now).createDraft(
      seller,
      "C0007",
    );

    expect(order.credit).toEqual({ availableCents: -50, exceedsCents: 50 });
  });
});

describe("orders service getOrder", () => {
  const item = (
    productCode: string,
    quantity: number,
    unitPriceCents: number,
  ) => ({
    productCode,
    description: `Produto ${productCode}`,
    unit: "UN",
    quantity,
    unitPriceCents,
    needsReview: false,
  });

  const reading = (
    order: Partial<StoredOrderDetail> = {},
    overrides: Partial<OrdersRepository> = {},
  ) =>
    fakeRepository({
      findVisibleOrder: vi.fn(() => Promise.resolve(visibleOrder(order))),
      ...overrides,
    });

  const withReceivable = (amountCents: number, dueOn = "2026-12-20") => ({
    listUnpaidReceivables: vi.fn(() =>
      Promise.resolve([{ number: 1, amountCents, dueOn }]),
    ),
  });

  it("returns the order with items by product code, subtotals and history", async () => {
    const repository = reading({
      totalCents: 108_000,
      items: [item("P00031", 3, 4500), item("P00012", 50, 1890)],
      history: [
        {
          fromStatus: null,
          toStatus: "DRAFT",
          changedBy: { role: "SELLER", sellerCode: "Patrícia Lins" },
          changedAt: new Date("2026-11-27T13:00:00Z"),
          note: null,
        },
        {
          fromStatus: "DRAFT",
          toStatus: "AWAITING_FINANCE",
          changedBy: { role: "FINANCE", sellerCode: null },
          changedAt: new Date("2026-11-28T13:00:00Z"),
          note: "Em análise",
        },
      ],
    });

    const order = await createOrdersService(repository, now).getOrder(
      seller,
      "order-1",
    );

    expect(order).toEqual({
      id: "order-1",
      status: "DRAFT",
      customer: { code: "C0007", companyName: "Construtora Maracatu" },
      items: [
        { ...item("P00012", 50, 1890), subtotalCents: 94_500 },
        { ...item("P00031", 3, 4500), subtotalCents: 13_500 },
      ],
      totalCents: 108_000,
      credit: { availableCents: 2_000_000, exceedsCents: 0 },
      history: [
        {
          fromStatus: null,
          toStatus: "DRAFT",
          changedBy: { name: "Patrícia Lins", role: "SELLER" },
          changedAt: "2026-11-27T13:00:00.000Z",
          note: null,
        },
        {
          fromStatus: "DRAFT",
          toStatus: "AWAITING_FINANCE",
          changedBy: { name: null, role: "FINANCE" },
          changedAt: "2026-11-28T13:00:00.000Z",
          note: "Em análise",
        },
      ],
    });
    expect(repository.findVisibleOrder).toHaveBeenCalledWith("order-1", {
      userId: "user-patricia",
      sellerCode: "Patrícia Lins",
    });
  });

  it.each(["MANAGER", "FINANCE"] as const)(
    "reads any order with its credit position for a %s",
    async (role) => {
      const repository = reading(
        { totalCents: 1_500_001 },
        withReceivable(500_000),
      );

      const order = await createOrdersService(repository, now).getOrder(
        { id: "user-x", role },
        "order-1",
      );

      expect(order.credit).toEqual({
        availableCents: 1_500_000,
        exceedsCents: 1,
      });
      expect(repository.findVisibleOrder).toHaveBeenCalledWith("order-1", null);
      expect(repository.findSellerCode).not.toHaveBeenCalled();
    },
  );

  it.each([
    { total: 1_500_000, exceeds: 0 },
    { total: 1_500_001, exceeds: 1 },
    { total: 0, exceeds: 0 },
  ])(
    "gives exceedsCents $exceeds for a total of $total with 1,500,000 available",
    async ({ total, exceeds }) => {
      const repository = reading(
        { totalCents: total },
        withReceivable(500_000),
      );

      const order = await createOrdersService(repository, now).getOrder(
        seller,
        "order-1",
      );

      expect(order.credit).toEqual({
        availableCents: 1_500_000,
        exceedsCents: exceeds,
      });
    },
  );

  it("counts a negative available credit in exceedsCents", async () => {
    const repository = reading(
      {
        totalCents: 1000,
        customer: customer({ creditLimitCents: 100_000 }),
      },
      withReceivable(600_000, "2026-11-17"),
    );

    const order = await createOrdersService(repository, now).getOrder(
      seller,
      "order-1",
    );

    expect(order.credit).toEqual({
      availableCents: -500_000,
      exceedsCents: 501_000,
    });
  });

  it("still returns the order of a blocked customer with an overdue receivable", async () => {
    const repository = reading(
      { customer: customer({ status: "BLOQUEADO" }) },
      withReceivable(100, "2026-11-17"),
    );

    const order = await createOrdersService(repository, now).getOrder(
      seller,
      "order-1",
    );

    expect(order.status).toBe("DRAFT");
  });

  it("gives a seller no credit, and reads no receivable, outside the own portfolio", async () => {
    const repository = reading({
      customer: customer({ sellerCode: "Juliana Freitas" }),
    });

    const order = await createOrdersService(repository, now).getOrder(
      seller,
      "order-1",
    );

    expect(order.credit).toBeNull();
    expect(repository.listUnpaidReceivables).not.toHaveBeenCalled();
  });

  it("answers 404 for an order that is not visible, without reading receivables", async () => {
    const repository = fakeRepository({
      findVisibleOrder: vi.fn(() => Promise.resolve(null)),
    });

    const problem = await rejection(
      createOrdersService(repository, now).getOrder(seller, "order-1"),
    );

    expect(problem.status).toBe(404);
    expect(problem.message).toBe("Order was not found.");
    expect(repository.listUnpaidReceivables).not.toHaveBeenCalled();
  });

  it.each([null, "", "  "])(
    "refuses an ADMIN and a seller with seller code %j before reading orders",
    async (sellerCode) => {
      const repository = fakeRepository({
        findSellerCode: vi.fn(() => Promise.resolve(sellerCode)),
      });
      const service = createOrdersService(repository, now);

      for (const session of [
        { id: "user-x", role: "ADMIN" } as const,
        seller,
      ]) {
        const problem = await rejection(service.getOrder(session, "order-1"));
        expect(problem.status).toBe(403);
      }
      expect(repository.findVisibleOrder).not.toHaveBeenCalled();
      expect(repository.findOrder).not.toHaveBeenCalled();
    },
  );
});

describe("orders service replaceItems", () => {
  const replace = (
    repository: OrdersRepository,
    items: { productCode: string; quantity: number }[],
  ) =>
    createOrdersService(repository, now).replaceItems(seller, "order-1", items);

  it("sums duplicates, prices from the table and stores the total", async () => {
    const repository = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([
          product("P00012", { listPriceCents: 1890 }),
          product("P00031", { listPriceCents: 4500 }),
        ]),
      ),
    });

    const order = await replace(repository, [
      { productCode: "P00012", quantity: 40 },
      { productCode: "P00012", quantity: 10 },
      { productCode: "P00031", quantity: 3 },
    ]);

    expect(order.items).toEqual([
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
    expect(order.totalCents).toBe(108_000);
    expect(order.status).toBe("DRAFT");
    expect(repository.findProducts).toHaveBeenCalledWith(["P00012", "P00031"]);
    expect(repository.replaceItems).toHaveBeenCalledWith({
      orderId: "order-1",
      items: [
        {
          productCode: "P00012",
          quantity: 50,
          unitPriceCents: 1890,
          needsReview: false,
        },
        {
          productCode: "P00031",
          quantity: 3,
          unitPriceCents: 4500,
          needsReview: false,
        },
      ],
      totalCents: 108_000,
      changedAt: now(),
    });
  });

  it("flags metre units for review without converting the quantity", async () => {
    const repository = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([
          product("A", { unit: "M" }),
          product("B", { unit: "MT" }),
          product("C", { unit: "m " }),
          product("D", { unit: "UN" }),
          product("E", { unit: "RL" }),
        ]),
      ),
    });

    const order = await replace(
      repository,
      ["A", "B", "C", "D", "E"].map((productCode) => ({
        productCode,
        quantity: 300,
      })),
    );

    expect(order.items.map((item) => item.needsReview)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(order.items.every((item) => item.quantity === 300)).toBe(true);
    expect(order.totalCents).toBe(5 * 300 * 1890);
  });

  it("empties the draft with an empty list", async () => {
    const repository = fakeRepository();

    const order = await replace(repository, []);

    expect(order.items).toEqual([]);
    expect(order.totalCents).toBe(0);
    expect(repository.replaceItems).toHaveBeenCalledWith(
      expect.objectContaining({ items: [], totalCents: 0 }),
    );
  });

  it("accepts quantities 1 and 9,999 and 50 distinct lines", async () => {
    const repository = fakeRepository();
    const fifty = Array.from({ length: 50 }, (_, index) => ({
      productCode: `P${String(index).padStart(2, "0")}`,
      quantity: 1,
    }));

    await expect(
      replace(repository, [{ productCode: "A", quantity: 9999 }]),
    ).resolves.toMatchObject({ totalCents: 9999 * 1890 });
    await expect(
      replace(repository, [{ productCode: "A", quantity: 1 }]),
    ).resolves.toMatchObject({ totalCents: 1890 });
    await expect(replace(repository, fifty)).resolves.toMatchObject({
      totalCents: 50 * 1890,
    });
  });

  it("refuses with 422 a summed quantity above 9,999", async () => {
    const repository = fakeRepository();

    const problem = await rejection(
      replace(repository, [
        { productCode: "A", quantity: 6000 },
        { productCode: "A", quantity: 6000 },
      ]),
    );

    expect(problem.status).toBe(422);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it("refuses with 422 more than 50 lines", async () => {
    const repository = fakeRepository();
    const fiftyOne = Array.from({ length: 51 }, (_, index) => ({
      productCode: `P${String(index).padStart(2, "0")}`,
      quantity: 1,
    }));

    const problem = await rejection(replace(repository, fiftyOne));

    expect(problem.status).toBe(422);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "an inactive product",
      found: [product("A", { active: false })],
    },
    { name: "an unknown product", found: [] },
    {
      name: "an inactive product mixed with a valid one",
      found: [product("A"), product("B", { active: false })],
    },
  ])("refuses with 422 $name", async ({ found }) => {
    const repository = fakeRepository({
      findProducts: vi.fn(() => Promise.resolve(found)),
    });

    const problem = await rejection(
      replace(repository, [
        { productCode: "A", quantity: 1 },
        { productCode: "B", quantity: 1 },
      ]),
    );

    expect(problem.status).toBe(422);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it("refuses with 422 a total that does not fit in 2,147,483,647 cents", async () => {
    const repository = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([product("A", { listPriceCents: 300_000 })]),
      ),
    });

    const problem = await rejection(
      replace(repository, [{ productCode: "A", quantity: 9999 }]),
    );

    expect(problem.status).toBe(422);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });
});

describe("orders service replaceItems guards", () => {
  const body = [{ productCode: "A", quantity: 1 }];
  const replace = (repository: OrdersRepository) =>
    createOrdersService(repository, now).replaceItems(seller, "order-1", body);

  it.each([
    "SENDING",
    "SENT",
    "SEND_ERROR",
    "CREDIT_BLOCKED",
    "AWAITING_FINANCE",
    "APPROVED",
    "REJECTED",
  ] as const)(
    "answers 409 order-not-draft for an order in %s, even when the customer is overdue",
    async (status) => {
      const repository = fakeRepository({
        findOrder: vi.fn(() => Promise.resolve(storedOrder({ status }))),
        findCustomer: vi.fn(() =>
          Promise.resolve(customer({ status: "BLOQUEADO" })),
        ),
      });

      const problem = await rejection(replace(repository));

      expect(problem.status).toBe(409);
      expect(problem.type).toBe(
        "https://node-boilerplate.dev/problems/order-not-draft",
      );
      expect(repository.findProducts).not.toHaveBeenCalled();
      expect(repository.replaceItems).not.toHaveBeenCalled();
    },
  );

  it("answers 409 order-not-draft when the order left DRAFT while saving", async () => {
    const repository = fakeRepository({
      replaceItems: vi.fn(() => Promise.resolve(false)),
    });

    const problem = await rejection(replace(repository));

    expect(problem.status).toBe(409);
    expect(problem.type).toBe(
      "https://node-boilerplate.dev/problems/order-not-draft",
    );
  });

  it.each([
    {
      name: "overdue receivables",
      status: "ATIVO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES"],
    },
    {
      name: "a blocked customer",
      status: "BLOQUEADO",
      overdue: false,
      reasons: ["CUSTOMER_BLOCKED"],
    },
    {
      name: "an inactive and overdue customer",
      status: "INATIVO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES", "CUSTOMER_INACTIVE"],
    },
  ] as const)(
    "answers 409 customer-not-eligible with the reasons for $name",
    async ({ status, overdue, reasons }) => {
      const repository = fakeRepository({
        findCustomer: vi.fn(() => Promise.resolve(customer({ status }))),
        listUnpaidReceivables: vi.fn(() =>
          Promise.resolve(
            overdue
              ? [{ number: 3, amountCents: 100, dueOn: "2026-11-17" }]
              : [],
          ),
        ),
      });

      const problem = await rejection(replace(repository));

      expect(problem.status).toBe(409);
      expect(problem.type).toBe(
        "https://node-boilerplate.dev/problems/customer-not-eligible",
      );
      expect(problem.extensions).toEqual({ reasons });
      expect(repository.replaceItems).not.toHaveBeenCalled();
    },
  );

  it("answers 403 for an order of another seller and does not replace", async () => {
    const repository = fakeRepository({
      findOrder: vi.fn(() =>
        Promise.resolve(storedOrder({ createdByUserId: "user-juliana" })),
      ),
    });

    const problem = await rejection(replace(repository));

    expect(problem.status).toBe(403);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it.each(["MANAGER", "FINANCE", "ADMIN"] as const)(
    "answers 403 for %s without reading anything",
    async (role) => {
      const repository = fakeRepository();

      const problem = await rejection(
        createOrdersService(repository, now).replaceItems(
          { id: "user-x", role },
          "order-1",
          body,
        ),
      );

      expect(problem.status).toBe(403);
      expect(repository.findOrder).not.toHaveBeenCalled();
    },
  );

  it("answers 403 for a seller without a seller code and 404 for an unknown order", async () => {
    const noCode = fakeRepository({
      findSellerCode: vi.fn(() => Promise.resolve(null)),
    });
    const unknown = fakeRepository({
      findOrder: vi.fn(() => Promise.resolve(null)),
    });

    expect((await rejection(replace(noCode))).status).toBe(403);
    expect((await rejection(replace(unknown))).status).toBe(404);
    expect(noCode.replaceItems).not.toHaveBeenCalled();
    expect(unknown.replaceItems).not.toHaveBeenCalled();
  });

  it("answers 403 when the customer left the seller's portfolio", async () => {
    const repository = fakeRepository({
      findCustomer: vi.fn(() => Promise.resolve(null)),
    });

    const problem = await rejection(replace(repository));

    expect(problem.status).toBe(403);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });
});

describe("orders service replaceItems refused product codes", () => {
  const replace = (
    repository: OrdersRepository,
    items: { productCode: string; quantity: number }[],
  ) =>
    createOrdersService(repository, now).replaceItems(seller, "order-1", items);

  const productType =
    "https://node-boilerplate.dev/problems/product-not-available";
  const quantityType =
    "https://node-boilerplate.dev/problems/quantity-too-large";

  it("names every inactive or unknown product, sorted, and not the valid ones", async () => {
    const repository = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([
          product("D", { active: false }),
          product("A"),
          product("B", { active: false }),
        ]),
      ),
    });

    const problem = await rejection(
      replace(
        repository,
        ["D", "C", "A", "B"].map((productCode) => ({
          productCode,
          quantity: 1,
        })),
      ),
    );

    expect(problem.status).toBe(422);
    expect(problem.type).toBe(productType);
    expect(problem.extensions).toEqual({ productCodes: ["B", "C", "D"] });
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it("reports the refused products even after a line that overflows the total", async () => {
    const repository = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([
          product("A", { listPriceCents: 300_000 }),
          product("B", { active: false }),
        ]),
      ),
    });

    const problem = await rejection(
      replace(repository, [
        { productCode: "A", quantity: 9999 },
        { productCode: "B", quantity: 1 },
        { productCode: "C", quantity: 1 },
      ]),
    );

    expect(problem.type).toBe(productType);
    expect(problem.extensions).toEqual({ productCodes: ["B", "C"] });
  });

  it("names every product whose summed quantity is above 9,999, sorted", async () => {
    const repository = fakeRepository();

    const problem = await rejection(
      replace(repository, [
        { productCode: "B", quantity: 5000 },
        { productCode: "A", quantity: 6000 },
        { productCode: "B", quantity: 5000 },
        { productCode: "A", quantity: 6000 },
        { productCode: "C", quantity: 1 },
      ]),
    );

    expect(problem.status).toBe(422);
    expect(problem.type).toBe(quantityType);
    expect(problem.extensions).toEqual({ productCodes: ["A", "B"] });
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it("gives no product codes for the 422 about more than 50 lines or the total", async () => {
    const fiftyOne = Array.from({ length: 51 }, (_, index) => ({
      productCode: `P${String(index).padStart(2, "0")}`,
      quantity: 1,
    }));
    const overflow = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([product("A", { listPriceCents: 300_000 })]),
      ),
    });

    const lines = await rejection(replace(fakeRepository(), fiftyOne));
    const total = await rejection(
      replace(overflow, [{ productCode: "A", quantity: 9999 }]),
    );

    expect(lines.status).toBe(422);
    expect(lines.extensions).toEqual({});
    expect(total.status).toBe(422);
    expect(total.extensions).toEqual({});
  });
});

describe("orders service listOrders", () => {
  it.each(["MANAGER", "FINANCE"] as const)(
    "asks for every order for a %s, with the filters and the page",
    async (role) => {
      const repository = fakeRepository();

      await createOrdersService(repository, now).listOrders(
        { id: "user-x", role },
        { customer: "C0007", status: "SENT", seller: "Marcos Viana", page: 2 },
      );

      expect(repository.listOrders).toHaveBeenCalledTimes(1);
      expect(repository.listOrders).toHaveBeenCalledWith({
        scope: null,
        filters: {
          customer: "C0007",
          status: "SENT",
          seller: "Marcos Viana",
        },
        page: 2,
        pageSize: 20,
      });
      expect(repository.findSellerCode).not.toHaveBeenCalled();
    },
  );

  it("restricts a SELLER to the own creations and the code read now", async () => {
    const repository = fakeRepository();

    await createOrdersService(repository, now).listOrders(seller, {
      status: "DRAFT",
      page: 1,
    });

    expect(repository.listOrders).toHaveBeenCalledWith({
      scope: { userId: "user-patricia", sellerCode: "Patrícia Lins" },
      filters: { status: "DRAFT" },
      page: 1,
      pageSize: 20,
    });
  });

  it("answers the orders with the date in ISO 8601", async () => {
    const summary = {
      id: "order-1",
      customer: { code: "C0007", companyName: "Construtora Maracatu" },
      seller: "Patrícia Lins",
      totalCents: 94_500,
      status: "SENT" as const,
      erpOrderNumber: 70_001,
    };
    const repository = fakeRepository({
      listOrders: vi.fn(() =>
        Promise.resolve({
          orders: [{ ...summary, createdAt: new Date("2026-11-27T13:00:00Z") }],
          count: 1,
        }),
      ),
    });

    const result = await createOrdersService(repository, now).listOrders(
      seller,
      { page: 1 },
    );

    expect(result).toEqual({
      orders: [{ ...summary, createdAt: "2026-11-27T13:00:00.000Z" }],
      page: 1,
      totalPages: 1,
    });
  });

  it.each([
    [0, 0],
    [1, 1],
    [20, 1],
    [21, 2],
    [41, 3],
  ])("counts %i orders as %i pages", async (count, totalPages) => {
    const repository = fakeRepository({
      listOrders: vi.fn(() => Promise.resolve({ orders: [], count })),
    });

    const result = await createOrdersService(repository, now).listOrders(
      seller,
      { page: 1 },
    );

    expect(result.totalPages).toBe(totalPages);
  });

  it.each([null, "", "  "])(
    "refuses an ADMIN and a seller with seller code %j before reading orders",
    async (sellerCode) => {
      const repository = fakeRepository({
        findSellerCode: vi.fn(() => Promise.resolve(sellerCode)),
      });
      const service = createOrdersService(repository, now);

      for (const session of [
        { id: "user-x", role: "ADMIN" } as const,
        seller,
      ]) {
        const problem = await rejection(
          service.listOrders(session, { page: 1 }),
        );
        expect(problem.status).toBe(403);
      }
      expect(repository.listOrders).not.toHaveBeenCalled();
    },
  );
});
