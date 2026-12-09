import { expect, it, vi } from "vitest";

import type { Database } from "../../shared/database/create-database.js";
import { createOrdersRepository } from "./orders.repository.js";

it("reads the order page and its count in one repeatable-read transaction", async () => {
  const page = Promise.resolve([]);
  const count = Promise.resolve(21);
  const transaction = vi.fn(() => Promise.all([page, count]));
  const database = {
    order: {
      findMany: vi.fn(() => page),
      count: vi.fn(() => count),
    },
    $transaction: transaction,
  } as unknown as Database;

  const result = await createOrdersRepository(database).listOrders({
    scope: null,
    filters: {},
    page: 3,
    pageSize: 20,
  });

  expect(result).toEqual({ orders: [], count: 21 });
  expect(transaction).toHaveBeenCalledExactlyOnceWith([page, count], {
    isolationLevel: "RepeatableRead",
  });
});

function transactionDouble({
  status = "DRAFT",
  itemCount = 0,
}: { status?: string | null; itemCount?: number } = {}) {
  const order: string[] = [];
  const transaction = {
    $queryRaw: vi.fn(() => {
      order.push("lock");
      return Promise.resolve(status === null ? [] : [{ status }]);
    }),
    order: {
      create: vi.fn(() => {
        order.push("order");
        return Promise.resolve({ id: "order-1" });
      }),
      update: vi.fn(() => {
        order.push("total");
        return Promise.resolve();
      }),
    },
    orderStatusChange: {
      create: vi.fn(() => {
        order.push("history");
        return Promise.resolve();
      }),
    },
    orderItem: {
      count: vi.fn(() => Promise.resolve(itemCount)),
      deleteMany: vi.fn(() => {
        order.push("delete-items");
        return Promise.resolve();
      }),
      createMany: vi.fn(() => {
        order.push("items");
        return Promise.resolve();
      }),
    },
  };
  const database = {
    $transaction: vi.fn((run: (tx: typeof transaction) => Promise<unknown>) =>
      run(transaction),
    ),
  } as unknown as Database;
  return { database, transaction, order };
}

const replacement = {
  orderId: "order-1",
  items: [
    {
      productCode: "A",
      quantity: 2,
      unitPriceCents: 1500,
      needsReview: false,
    },
  ],
  totalCents: 3000,
  changedAt: new Date("2026-12-08T12:00:00Z"),
};
const draft = {
  customerCode: "C0007",
  createdByUserId: "user-1",
  sellerCode: "S001",
  createdAt: new Date("2026-12-08T12:00:00Z"),
};

it("creates a linked draft with its first status change and the step in one transaction", async () => {
  const { database, transaction, order } = transactionDouble();
  const step = vi.fn(() => {
    order.push("step");
    return Promise.resolve(true);
  });

  await expect(
    createOrdersRepository(database).createLinkedDraft(draft, step),
  ).resolves.toEqual({ id: "order-1" });
  expect(order).toEqual(["order", "history", "step"]);
  expect(step).toHaveBeenCalledWith(transaction, "order-1");
});

it("rolls the linked draft back when the step refuses", async () => {
  const { database } = transactionDouble();

  await expect(
    createOrdersRepository(database).createLinkedDraft(draft, () =>
      Promise.resolve(false),
    ),
  ).resolves.toBeNull();
});

it("fills an empty draft under the row lock, then runs the step", async () => {
  const { database, order } = transactionDouble();
  const step = vi.fn(() => {
    order.push("step");
    return Promise.resolve(true);
  });

  await expect(
    createOrdersRepository(database).fillImportedItems(replacement, step),
  ).resolves.toBe("filled");
  expect(order).toEqual(["lock", "total", "delete-items", "items", "step"]);
});

it("keeps items already in the draft and still runs the step", async () => {
  const { database, order } = transactionDouble({ itemCount: 1 });
  const step = vi.fn(() => {
    order.push("step");
    return Promise.resolve(true);
  });

  await expect(
    createOrdersRepository(database).fillImportedItems(replacement, step),
  ).resolves.toBe("kept");
  expect(order).toEqual(["lock", "step"]);
});

it.each([
  ["CREDIT_BLOCKED", true, "not_draft"],
  [null, true, "not_draft"],
  ["DRAFT", false, "declined"],
] as const)(
  "answers %s with step %s as %s",
  async (status, accepted, expected) => {
    const { database } = transactionDouble({ status });
    const step = vi.fn(() => Promise.resolve(accepted));

    await expect(
      createOrdersRepository(database).fillImportedItems(replacement, step),
    ).resolves.toBe(expected);
    if (status !== "DRAFT") expect(step).not.toHaveBeenCalled();
  },
);

it("hides a storage error of the step behind the generic order error", async () => {
  const { database } = transactionDouble();

  await expect(
    createOrdersRepository(database).fillImportedItems(replacement, () =>
      Promise.reject(new Error("constraint on C0007")),
    ),
  ).rejects.toThrow("Order data could not be read or saved.");
});
