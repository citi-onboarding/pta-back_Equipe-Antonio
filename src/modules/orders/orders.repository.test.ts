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
