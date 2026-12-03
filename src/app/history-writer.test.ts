import { expect, it } from "vitest";

import type { Database } from "../shared/database/create-database.js";
import type { PreparedHistory } from "./history-preflight.js";
import { writePreparedHistory } from "./history-writer.js";

const empty: PreparedHistory = {
  generationDigest: "b".repeat(64),
  orders: [],
  items: [],
  receivables: [],
  issues: [],
  counts: [],
};

function failingDatabase(error: unknown) {
  const updates: unknown[] = [];
  const database = {
    syncRun: {
      create: () => Promise.resolve({ id: 7 }),
      update: (argument: unknown) => {
        updates.push(argument);
        return Promise.resolve({});
      },
    },
    $transaction: () => Promise.reject(error),
  } as unknown as Database;
  return { database, updates };
}

function prismaError(code: string): Error {
  return Object.assign(new Error("private transaction detail"), { code });
}

it("records a transaction deadline as timeout and reports only its code", async () => {
  const { database, updates } = failingDatabase(prismaError("P2028"));
  const codes: string[] = [];

  expect(
    await writePreparedHistory(database, empty, (code) => codes.push(code)),
  ).toBe("failed");

  expect(updates).toEqual([
    {
      where: { id: 7 },
      data: expect.objectContaining({
        result: "failed",
        failureKind: "timeout",
      }) as unknown,
    },
  ]);
  expect(codes).toEqual(["P2028"]);
});

it("keeps other database codes as write_failed", async () => {
  const { database, updates } = failingDatabase(prismaError("P2002"));
  const codes: string[] = [];

  expect(
    await writePreparedHistory(database, empty, (code) => codes.push(code)),
  ).toBe("failed");

  expect(updates).toEqual([
    {
      where: { id: 7 },
      data: expect.objectContaining({ failureKind: "write_failed" }) as unknown,
    },
  ]);
  expect(codes).toEqual(["P2002"]);
});

it("reports no code for an error without a Prisma code", async () => {
  const { database, updates } = failingDatabase(
    Object.assign(new Error("private"), { code: "ECONNRESET" }),
  );
  const codes: string[] = [];

  expect(
    await writePreparedHistory(database, empty, (code) => codes.push(code)),
  ).toBe("failed");

  expect(updates).toEqual([
    {
      where: { id: 7 },
      data: expect.objectContaining({ failureKind: "write_failed" }) as unknown,
    },
  ]);
  expect(codes).toEqual([]);
});
