import { expect, it, vi } from "vitest";

import type { Database } from "../../shared/database/create-database.js";
import { createContractsImportRepository } from "./contracts.repository.js";

it("takes the shared write lock and refuses before upserting when a proposal was confirmed", async () => {
  const order: string[] = [];
  const transaction = {
    $executeRaw: vi.fn().mockImplementation(() => {
      order.push("lock");
      return Promise.resolve();
    }),
    contractProposal: {
      count: vi.fn().mockImplementation(() => {
        order.push("count");
        return Promise.resolve(1);
      }),
    },
    contract: { upsert: vi.fn() },
  };
  const database = {
    $transaction: vi
      .fn()
      .mockImplementation(
        (operation: (tx: typeof transaction) => Promise<unknown>) =>
          operation(transaction),
      ),
  } as unknown as Database;

  const result = await createContractsImportRepository(
    database,
  ).upsertContracts([
    {
      number: "CT-1",
      customerCode: "C1",
      startsOn: "2026-01-01",
      endsOn: "2027-01-01",
      noticeDays: 30,
      autoRenewal: false,
      paymentTermsDays: 30,
      minimumMonthlyCents: 100,
      hasAmendment: false,
    },
  ]);

  expect(result).toBe("confirmed_proposal");
  expect(order).toEqual(["lock", "count"]);
  expect(transaction.contract.upsert).not.toHaveBeenCalled();
});
