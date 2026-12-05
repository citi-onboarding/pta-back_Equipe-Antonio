import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import { createHistoryLoadRepository } from "./history-load.repository.js";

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
  await connected()
    .$executeRaw`TRUNCATE history_load_counts, history_load_issues, sync_runs RESTART IDENTITY`;
});

function connected(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

const CUSTOMERS = "Clientes - Comercial.xlsx";
const ORDERS = "Pedidos 2025-2026 - Comercial.xlsx";
const TITLES = "titulos.csv";
const oldGeneration = "0".repeat(64);
const generation = "1".repeat(64);
const otherGeneration = "2".repeat(64);

type Result = "running" | "completed" | "interrupted" | "failed";

async function addRun(
  startedAt: string,
  result: Result,
  kind: "history_load" | "erp_sync" = "history_load",
): Promise<number> {
  const run = await connected().syncRun.create({
    data: {
      kind,
      startedAt: new Date(startedAt),
      endedAt: result === "running" ? null : new Date(startedAt),
      result,
    },
    select: { id: true },
  });
  return run.id;
}

async function addCounts(
  runId: number,
  generationDigest: string,
  sourceFile: string,
  counts: {
    loaded: number;
    discarded: number;
    pending: number;
    corrected: number;
  },
) {
  await connected().historyLoadCount.create({
    data: {
      runId,
      generationDigest,
      sourceFile,
      read: counts.loaded + counts.discarded + counts.pending,
      ...counts,
    },
  });
}

async function addIssues(
  generationDigest: string,
  rows: [file: string, line: number, action: string, reason: string][],
) {
  await connected().historyLoadIssue.createMany({
    data: rows.map(([sourceFile, sourceLine, action, reason]) => ({
      generationDigest,
      sourceFile,
      sourceLine,
      action,
      reason,
    })),
  });
}

/** An older load, the current one, and newer runs that must not replace it. */
async function seedLoads(): Promise<number> {
  const older = await addRun("2026-12-01T10:00:00Z", "completed");
  await addCounts(older, oldGeneration, ORDERS, {
    loaded: 10,
    discarded: 0,
    pending: 5,
    corrected: 0,
  });
  await addIssues(oldGeneration, [
    [ORDERS, 8_231, "pending", "seller_unmatched"],
    [ORDERS, 99, "pending", "order_number_missing"],
  ]);

  const current = await addRun("2026-12-03T10:00:00Z", "completed");
  // Inserted out of name order on purpose.
  await addCounts(current, generation, TITLES, {
    loaded: 3,
    discarded: 0,
    pending: 1,
    corrected: 1,
  });
  await addCounts(current, generation, ORDERS, {
    loaded: 15_311,
    discarded: 30,
    pending: 18,
    corrected: 412,
  });
  await addCounts(current, generation, CUSTOMERS, {
    loaded: 120,
    discarded: 6,
    pending: 3,
    corrected: 0,
  });
  await addIssues(generation, [
    [TITLES, 7, "loaded", "accepted"],
    [TITLES, 6, "pending", "title_conflict"],
    [TITLES, 5, "corrected", "money_format"],
    [TITLES, 5, "corrected", "date_format"],
    [ORDERS, 8_231, "pending", "customer_unmatched"],
    [ORDERS, 41, "loaded", "accepted"],
    [ORDERS, 40, "loaded", "accepted"],
    [ORDERS, 30, "discarded", "duplicate_item"],
    [ORDERS, 21, "corrected", "date_format"],
    [ORDERS, 20, "corrected", "date_format"],
    [ORDERS, 10, "pending", "customer_unmatched"],
    [CUSTOMERS, 4, "pending", "customer_unmatched"],
    [CUSTOMERS, 3, "discarded", "duplicate_customer"],
  ]);

  await addRun("2026-12-03T11:00:00Z", "failed");
  await addRun("2026-12-03T12:00:00Z", "interrupted");
  await addRun("2026-12-03T13:00:00Z", "running");
  await addRun("2026-12-03T14:00:00Z", "completed", "erp_sync");
  return current;
}

const currentProblems: [string, number, string, string][] = [
  [CUSTOMERS, 3, "discarded", "duplicate_customer"],
  [CUSTOMERS, 4, "pending", "customer_unmatched"],
  [ORDERS, 10, "pending", "customer_unmatched"],
  [ORDERS, 20, "corrected", "date_format"],
  [ORDERS, 21, "corrected", "date_format"],
  [ORDERS, 30, "discarded", "duplicate_item"],
  [ORDERS, 8_231, "pending", "customer_unmatched"],
  [TITLES, 5, "corrected", "date_format"],
  [TITLES, 5, "corrected", "money_format"],
  [TITLES, 6, "pending", "title_conflict"],
];
const asItems = (rows: typeof currentProblems) =>
  rows.map(([sourceFile, sourceLine, action, reason]) => ({
    sourceFile,
    sourceLine,
    action,
    reason,
  }));

describe("latest completed history load", () => {
  it("is absent before any history load", async () => {
    const repository = createHistoryLoadRepository(connected());

    expect(await repository.latestReport()).toBeNull();
    expect(await repository.listIssues({ page: 1, pageSize: 50 })).toEqual({
      run: null,
      items: [],
      total: 0,
    });
  });

  it("is absent when no history load completed", async () => {
    await addRun("2026-12-03T11:00:00Z", "failed");
    await addRun("2026-12-03T12:00:00Z", "interrupted");
    await addRun("2026-12-03T13:00:00Z", "running");
    await addRun("2026-12-03T14:00:00Z", "completed", "erp_sync");
    const repository = createHistoryLoadRepository(connected());

    expect(await repository.latestReport()).toBeNull();
    expect(await repository.listIssues({ page: 1, pageSize: 50 })).toEqual({
      run: null,
      items: [],
      total: 0,
    });
  });

  it("reports the newest completed load's counts and problems in file order", async () => {
    const current = await seedLoads();

    const report =
      await createHistoryLoadRepository(connected()).latestReport();

    expect(report).toEqual({
      run: {
        id: current,
        startedAt: new Date("2026-12-03T10:00:00Z"),
        endedAt: new Date("2026-12-03T10:00:00Z"),
        generation,
      },
      files: [
        {
          sourceFile: CUSTOMERS,
          read: 129,
          loaded: 120,
          corrected: 0,
          discarded: 6,
          pending: 3,
          problems: [
            { action: "discarded", reason: "duplicate_customer", count: 1 },
            { action: "pending", reason: "customer_unmatched", count: 1 },
          ],
        },
        {
          sourceFile: ORDERS,
          read: 15_359,
          loaded: 15_311,
          corrected: 412,
          discarded: 30,
          pending: 18,
          problems: [
            { action: "corrected", reason: "date_format", count: 2 },
            { action: "discarded", reason: "duplicate_item", count: 1 },
            { action: "pending", reason: "customer_unmatched", count: 2 },
          ],
        },
        {
          sourceFile: TITLES,
          read: 4,
          loaded: 3,
          corrected: 1,
          discarded: 0,
          pending: 1,
          problems: [
            { action: "corrected", reason: "date_format", count: 1 },
            { action: "corrected", reason: "money_format", count: 1 },
            { action: "pending", reason: "title_conflict", count: 1 },
          ],
        },
      ],
    });
    for (const file of report?.files ?? [])
      expect(file.read).toBe(file.loaded + file.discarded + file.pending);
  });

  it("chooses the higher run id when two completed loads start together", async () => {
    const first = await addRun("2026-12-03T10:00:00Z", "completed");
    await addCounts(first, generation, ORDERS, {
      loaded: 1,
      discarded: 0,
      pending: 0,
      corrected: 0,
    });
    const second = await addRun("2026-12-03T10:00:00Z", "completed");
    await addCounts(second, otherGeneration, ORDERS, {
      loaded: 2,
      discarded: 0,
      pending: 0,
      corrected: 0,
    });
    const repository = createHistoryLoadRepository(connected());

    const report = await repository.latestReport();

    expect(report?.run).toMatchObject({
      id: second,
      generation: otherGeneration,
    });
    expect(report?.files.map((file) => file.read)).toEqual([2]);
    expect(
      (await repository.listIssues({ page: 1, pageSize: 50 })).run,
    ).toEqual({ id: second, generation: otherGeneration });
  });

  it("chooses the completed load with the highest id even when its start time is earlier, as the production guide does", async () => {
    const first = await addRun("2026-12-03T10:00:00Z", "completed");
    await addCounts(first, generation, ORDERS, {
      loaded: 1,
      discarded: 0,
      pending: 0,
      corrected: 0,
    });
    // The writer takes startedAt from the operator's clock, which can lag.
    const second = await addRun("2026-12-02T10:00:00Z", "completed");
    await addCounts(second, otherGeneration, ORDERS, {
      loaded: 2,
      discarded: 0,
      pending: 0,
      corrected: 0,
    });
    const repository = createHistoryLoadRepository(connected());

    const report = await repository.latestReport();

    expect(second).toBeGreaterThan(first);
    expect(report?.run).toMatchObject({
      id: second,
      generation: otherGeneration,
    });
    expect(report?.files.map((file) => file.read)).toEqual([2]);
    expect(
      (await repository.listIssues({ page: 1, pageSize: 50 })).run,
    ).toEqual({ id: second, generation: otherGeneration });
  });

  it("reports a completed run without counts with no generation and no line", async () => {
    await seedLoads();
    const bare = await addRun("2026-12-03T15:00:00Z", "completed");
    const repository = createHistoryLoadRepository(connected());

    expect(await repository.latestReport()).toEqual({
      run: {
        id: bare,
        startedAt: new Date("2026-12-03T15:00:00Z"),
        endedAt: new Date("2026-12-03T15:00:00Z"),
        generation: null,
      },
      files: [],
    });
    expect(await repository.listIssues({ page: 1, pageSize: 50 })).toEqual({
      run: { id: bare, generation: null },
      items: [],
      total: 0,
    });
  });
});

describe("history load issue list", () => {
  it("lists only the current generation's problems in file, line, action and reason order", async () => {
    const current = await seedLoads();

    const page = await createHistoryLoadRepository(connected()).listIssues({
      page: 1,
      pageSize: 50,
    });

    expect(page).toEqual({
      run: { id: current, generation },
      items: asItems(currentProblems),
      total: currentProblems.length,
    });
  });

  it("filters by exact file and reason", async () => {
    await seedLoads();

    const page = await createHistoryLoadRepository(connected()).listIssues({
      file: ORDERS,
      type: "customer_unmatched",
      page: 1,
      pageSize: 50,
    });

    expect(page.items).toEqual(
      asItems([
        [ORDERS, 10, "pending", "customer_unmatched"],
        [ORDERS, 8_231, "pending", "customer_unmatched"],
      ]),
    );
    expect(page.total).toBe(2);
  });

  it("filters by file alone and by reason alone", async () => {
    await seedLoads();
    const repository = createHistoryLoadRepository(connected());

    const titles = await repository.listIssues({
      file: TITLES,
      page: 1,
      pageSize: 50,
    });
    const unmatched = await repository.listIssues({
      type: "customer_unmatched",
      page: 1,
      pageSize: 50,
    });

    expect(titles.items).toEqual(
      asItems(currentProblems.filter(([file]) => file === TITLES)),
    );
    expect(titles.total).toBe(3);
    expect(unmatched.items).toEqual(
      asItems(
        currentProblems.filter(
          ([, , , reason]) => reason === "customer_unmatched",
        ),
      ),
    );
    expect(unmatched.total).toBe(3);
  });

  it("pages without repeating a line and keeps the total past the end", async () => {
    await seedLoads();
    const repository = createHistoryLoadRepository(connected());

    const first = await repository.listIssues({ page: 1, pageSize: 4 });
    const second = await repository.listIssues({ page: 2, pageSize: 4 });
    const third = await repository.listIssues({ page: 3, pageSize: 4 });
    const beyond = await repository.listIssues({ page: 4, pageSize: 4 });

    expect([...first.items, ...second.items, ...third.items]).toEqual(
      asItems(currentProblems),
    );
    expect(first.items).toHaveLength(4);
    expect(third.items).toHaveLength(2);
    expect(beyond.items).toEqual([]);
    expect([first, second, third, beyond].map((page) => page.total)).toEqual([
      10, 10, 10, 10,
    ]);
  });

  it("answers an empty page for unknown file or reason", async () => {
    await seedLoads();
    const repository = createHistoryLoadRepository(connected());

    for (const filter of [
      { file: "missing.xlsx" },
      { type: "accepted" },
      { type: "order_number_missing" },
    ])
      expect(
        await repository.listIssues({ ...filter, page: 1, pageSize: 50 }),
      ).toMatchObject({ items: [], total: 0 });
  });
});
