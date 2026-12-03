import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import type { PreparedHistory } from "./history-preflight.js";
import { writePreparedHistory } from "./history-writer.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  await db().$executeRawUnsafe(`
    TRUNCATE TABLE history_order_items, history_orders, history_receivables,
      history_load_issues, history_load_counts, sync_runs RESTART IDENTITY CASCADE
  `);
});

function db(): Database {
  if (!database) throw new Error("Database unavailable");
  return database;
}

function prepared(): PreparedHistory {
  const issuedOn = new Date("2026-09-30T00:00:00.000Z");
  return {
    generationDigest: "b".repeat(64),
    orders: [
      {
        orderNumber: "1001",
        orderedOn: new Date("2025-02-03T00:00:00.000Z"),
        customerCode: "C0001",
        sellerCode: "V01",
        cancelled: true,
      },
    ],
    items: [
      {
        sourceFile: "orders.xlsx",
        sourceLine: 5,
        orderNumber: "1001",
        productCode: "P00001",
        quantity: 2,
        unit: "UN",
        unitPriceCents: 1234,
        totalCents: 2468,
        identityDigest: "a".repeat(64),
      },
    ],
    receivables: [
      {
        number: 901001,
        customerCode: "C0001",
        orderNumber: "1001",
        installment: "1/1",
        amountCents: 2468,
        issuedOn,
        dueOn: new Date("2026-10-30T00:00:00.000Z"),
        paidOn: new Date("2026-10-30T00:00:00.000Z"),
        status: "PAGO",
        sourceFile: "receivables.csv",
        sourceLine: 2,
      },
    ],
    issues: [
      {
        sourceFile: "customers.xlsx",
        sourceLine: 2,
        action: "loaded",
        reason: "accepted",
      },
      {
        sourceFile: "orders.xlsx",
        sourceLine: 5,
        action: "loaded",
        reason: "accepted",
      },
      {
        sourceFile: "receivables.csv",
        sourceLine: 2,
        action: "loaded",
        reason: "accepted",
      },
    ],
    counts: ["customers.xlsx", "orders.xlsx", "receivables.csv"].map(
      (sourceFile) => ({
        sourceFile,
        read: 1,
        loaded: 1,
        discarded: 0,
        pending: 0,
        corrected: 0,
      }),
    ),
  };
}

it("loads into fresh migrations without ERP rows and repeats without changing history", async () => {
  const generation = prepared();

  expect(await writePreparedHistory(db(), generation)).toBe("completed");
  expect(await writePreparedHistory(db(), generation)).toBe("completed");

  expect(await db().customer.count()).toBe(0);
  expect(await db().product.count()).toBe(0);
  expect(await db().historyOrder.count()).toBe(1);
  expect(await db().historyOrderItem.count()).toBe(1);
  expect(await db().historyReceivable.count()).toBe(1);
  expect(await db().historyLoadIssue.count()).toBe(3);
  expect(await db().historyLoadCount.count()).toBe(6);
  expect(
    await db().syncRun.count({
      where: { kind: "history_load", result: "completed" },
    }),
  ).toBe(2);
  const sales = await db().$queryRaw<{ cents: bigint }[]>`
    SELECT COALESCE(SUM(i.total_cents), 0) AS cents
    FROM history_order_items i JOIN history_orders o ON o.order_number = i.order_number
    WHERE o.cancelled = false
  `;
  expect(sales[0]?.cents).toBe(0n);
});

it("enforces the historical title cutoff in the database", async () => {
  const title = prepared().receivables[0];
  if (!title) throw new Error("Synthetic title missing");
  await expect(
    db().historyReceivable.create({
      data: {
        ...title,
        issuedOn: new Date("2026-10-01T00:00:00.000Z"),
        payloadDigest: "d".repeat(64),
      },
    }),
  ).rejects.toThrow();
  expect(await db().historyReceivable.count()).toBe(0);
});

it("rejects a changed payload under an existing natural key", async () => {
  expect(await writePreparedHistory(db(), prepared())).toBe("completed");
  const changed = prepared();
  const item = changed.items[0];
  if (!item) throw new Error("Synthetic item missing");
  item.unitPriceCents = 1400;
  item.totalCents = 2800;

  expect(await writePreparedHistory(db(), changed)).toBe("failed");

  expect((await db().historyOrderItem.findFirst())?.unitPriceCents).toBe(1234);
  expect(
    await db().syncRun.count({
      where: {
        kind: "history_load",
        result: "failed",
        failureKind: "conflict",
      },
    }),
  ).toBe(1);
});

it("keeps issue decisions scoped to each prepared generation", async () => {
  expect(await writePreparedHistory(db(), prepared())).toBe("completed");
  const revised = prepared();
  revised.generationDigest = "c".repeat(64);
  revised.issues.push({
    sourceFile: "orders.xlsx",
    sourceLine: 5,
    action: "corrected",
    reason: "status_format",
  });
  const orderCount = revised.counts.find(
    (row) => row.sourceFile === "orders.xlsx",
  );
  if (!orderCount) throw new Error("Synthetic count missing");
  orderCount.corrected = 1;

  expect(await writePreparedHistory(db(), revised)).toBe("completed");

  expect(
    await db().historyLoadIssue.count({
      where: { generationDigest: "b".repeat(64) },
    }),
  ).toBe(3);
  expect(
    await db().historyLoadIssue.count({
      where: { generationDigest: "c".repeat(64) },
    }),
  ).toBe(4);
  expect(
    await db().historyLoadCount.count({
      where: { generationDigest: "c".repeat(64) },
    }),
  ).toBe(3);
});

it("rolls back staged orders when a later item insert fails", async () => {
  await db().$executeRawUnsafe(`
    ALTER TABLE history_order_items ADD CONSTRAINT test_reject_item CHECK (quantity <> 2)
  `);
  try {
    expect(await writePreparedHistory(db(), prepared())).toBe("failed");
    expect(await db().historyOrder.count()).toBe(0);
    expect(await db().historyOrderItem.count()).toBe(0);
    expect(await db().historyLoadIssue.count()).toBe(0);
    expect(await db().historyLoadCount.count()).toBe(0);
    expect(
      await db().syncRun.count({
        where: {
          kind: "history_load",
          result: "failed",
          failureKind: "write_failed",
        },
      }),
    ).toBe(1);
  } finally {
    await db().$executeRawUnsafe(
      `ALTER TABLE history_order_items DROP CONSTRAINT test_reject_item`,
    );
  }
});

it("marks an abandoned history run interrupted without touching ERP runs", async () => {
  const abandoned = await db().syncRun.create({
    data: { kind: "history_load", startedAt: new Date(), result: "running" },
  });
  const erp = await db().syncRun.create({
    data: { kind: "erp_sync", startedAt: new Date(), result: "running" },
  });

  expect(await writePreparedHistory(db(), prepared())).toBe("completed");

  expect(
    (await db().syncRun.findUnique({ where: { id: abandoned.id } }))?.result,
  ).toBe("interrupted");
  expect(
    (await db().syncRun.findUnique({ where: { id: erp.id } }))?.result,
  ).toBe("running");
});

it("refuses a concurrent writer while the history advisory lock is held", async () => {
  await db().$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT pg_advisory_xact_lock(210, 10)::text AS locked`;
    expect(await writePreparedHistory(db(), prepared())).toBe("busy");
  });

  expect(await db().historyOrder.count()).toBe(0);
  expect(
    await db().syncRun.count({
      where: { kind: "history_load", result: "failed", failureKind: "busy" },
    }),
  ).toBe(1);
});

function twoRowGeneration(): PreparedHistory {
  const generation = prepared();
  const [item] = generation.items;
  const [title] = generation.receivables;
  if (!item || !title) throw new Error("Synthetic rows missing");
  generation.items.push({
    ...item,
    sourceLine: 6,
    productCode: "P00002",
    quantity: 1,
    unitPriceCents: 500,
    totalCents: 500,
    identityDigest: "e".repeat(64),
  });
  generation.receivables.push({
    ...title,
    number: 901002,
    installment: "2/2",
    amountCents: 500,
    sourceLine: 3,
  });
  return generation;
}

async function tableCounts(): Promise<number[]> {
  return [
    await db().historyOrder.count(),
    await db().historyOrderItem.count(),
    await db().historyReceivable.count(),
    await db().historyLoadIssue.count(),
    await db().historyLoadCount.count(),
  ];
}

async function expectRefusedAsConflict(
  generation: PreparedHistory,
  before: number[],
): Promise<void> {
  expect(await writePreparedHistory(db(), generation)).toBe("failed");
  const run = await db().syncRun.findFirst({
    where: { kind: "history_load" },
    orderBy: { id: "desc" },
  });
  if (!run) throw new Error("History run missing");
  expect(run.result).toBe("failed");
  expect(run.failureKind).toBe("conflict");
  expect(await tableCounts()).toEqual(before);
  expect(
    await db().historyLoadIssue.count({
      where: { generationDigest: generation.generationDigest },
    }),
  ).toBe(0);
  expect(await db().historyLoadCount.count({ where: { runId: run.id } })).toBe(
    0,
  );
}

it("refuses a later generation that drops an accepted title", async () => {
  expect(await writePreparedHistory(db(), twoRowGeneration())).toBe(
    "completed",
  );
  const before = await tableCounts();
  const revised = twoRowGeneration();
  revised.generationDigest = "c".repeat(64);
  revised.receivables.pop();

  await expectRefusedAsConflict(revised, before);
  expect(
    await db().historyReceivable.count({ where: { number: 901002 } }),
  ).toBe(1);
});

it("still completes when a pending row becomes accepted without collision", async () => {
  const first = twoRowGeneration();
  const lastItem = first.items.pop();
  if (!lastItem) throw new Error("Synthetic item missing");
  expect(await writePreparedHistory(db(), first)).toBe("completed");
  const revised = twoRowGeneration();
  revised.generationDigest = "c".repeat(64);

  expect(await writePreparedHistory(db(), revised)).toBe("completed");
  expect(await db().historyOrderItem.count()).toBe(2);
});

it("refuses a later generation that drops an accepted item of a kept order", async () => {
  expect(await writePreparedHistory(db(), twoRowGeneration())).toBe(
    "completed",
  );
  const before = await tableCounts();
  const revised = twoRowGeneration();
  revised.generationDigest = "c".repeat(64);
  revised.items.pop();

  await expectRefusedAsConflict(revised, before);
  expect(await db().historyOrderItem.count({ where: { sourceLine: 6 } })).toBe(
    1,
  );
});

it("refuses a newly accepted item that collides with a loaded item from another line", async () => {
  expect(await writePreparedHistory(db(), twoRowGeneration())).toBe(
    "completed",
  );
  const before = await tableCounts();
  const revised = twoRowGeneration();
  revised.generationDigest = "c".repeat(64);
  const loaded = revised.items.pop();
  if (!loaded) throw new Error("Synthetic item missing");
  revised.items.push({ ...loaded, sourceLine: 4 });

  await expectRefusedAsConflict(revised, before);
  expect(await db().historyOrderItem.count({ where: { sourceLine: 6 } })).toBe(
    1,
  );
});
