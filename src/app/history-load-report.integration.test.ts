import { createHash, randomBytes } from "node:crypto";

import request from "supertest";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { createApp } from "./create-app.js";
import type { PreparedHistory } from "./history-preflight.js";
import { writePreparedHistory } from "./history-writer.js";

// The report reads what the S2-10 writer stores. Writing through the writer
// itself, instead of inserting rows by hand, is the S2-11 acceptance of the
// table contract: a change in what the writer stores turns this test red.

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let app: ReturnType<typeof createApp>;
let adminToken = "";

const CUSTOMERS = "Clientes - Comercial.xlsx";
const ORDERS = "Pedidos 2025-2026 - Comercial.xlsx";
const TITLES = "titulos.csv";

function db(): Database {
  if (!database) throw new Error("Database unavailable");
  return database;
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  const user = await database.user.create({
    data: {
      email: "history-report-admin@example.test",
      passwordHash: "not-used",
      role: "ADMIN",
    },
  });
  adminToken = randomBytes(32).toString("base64url");
  await database.session.create({
    data: {
      userId: user.id,
      tokenDigest: createHash("sha256").update(adminToken).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      CORS_ORIGINS: "http://localhost:5173",
      LOG_LEVEL: "silent",
    }),
  });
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

/**
 * A small generation with the reasons the preparation really produces
 * (analysis/clean-history.py): a customer and an order line without a matching
 * customer, an order line whose customer came from the order, a repeated order
 * item, and a title line with two correction reasons. Every loaded line is also
 * recorded as loaded/accepted, as the preparation does.
 */
function prepared(): PreparedHistory {
  return {
    generationDigest: "e".repeat(64),
    orders: [
      {
        orderNumber: "1001",
        orderedOn: new Date("2025-02-03T00:00:00.000Z"),
        customerCode: "C0001",
        sellerCode: "V01",
        cancelled: false,
      },
      {
        orderNumber: "1002",
        orderedOn: new Date("2025-03-04T00:00:00.000Z"),
        customerCode: "C0002",
        sellerCode: "V01",
        cancelled: false,
      },
    ],
    items: [
      {
        sourceFile: ORDERS,
        sourceLine: 5,
        orderNumber: "1001",
        productCode: "P00001",
        quantity: 2,
        unit: "UN",
        unitPriceCents: 1234,
        totalCents: 2468,
        identityDigest: "a".repeat(64),
      },
      {
        sourceFile: ORDERS,
        sourceLine: 6,
        orderNumber: "1002",
        productCode: "P00002",
        quantity: 1,
        unit: "UN",
        unitPriceCents: 500,
        totalCents: 500,
        identityDigest: "d".repeat(64),
      },
    ],
    receivables: [
      {
        number: 901001,
        customerCode: "C0001",
        orderNumber: "1001",
        installment: "1/1",
        amountCents: 2468,
        issuedOn: new Date("2026-09-30T00:00:00.000Z"),
        dueOn: new Date("2026-10-30T00:00:00.000Z"),
        paidOn: new Date("2026-10-30T00:00:00.000Z"),
        status: "PAGO",
        sourceFile: TITLES,
        sourceLine: 2,
      },
      {
        number: 901002,
        customerCode: "C0002",
        orderNumber: "1002",
        installment: "1/2",
        amountCents: 250,
        issuedOn: new Date("2026-09-15T00:00:00.000Z"),
        dueOn: new Date("2026-10-15T00:00:00.000Z"),
        paidOn: null,
        status: "EM_ABERTO",
        sourceFile: TITLES,
        sourceLine: 3,
      },
    ],
    issues: [
      {
        sourceFile: CUSTOMERS,
        sourceLine: 2,
        action: "loaded",
        reason: "accepted",
      },
      {
        sourceFile: CUSTOMERS,
        sourceLine: 3,
        action: "pending",
        reason: "customer_unmatched",
      },
      {
        sourceFile: ORDERS,
        sourceLine: 5,
        action: "loaded",
        reason: "accepted",
      },
      {
        sourceFile: ORDERS,
        sourceLine: 6,
        action: "corrected",
        reason: "customer_from_order",
      },
      {
        sourceFile: ORDERS,
        sourceLine: 6,
        action: "loaded",
        reason: "accepted",
      },
      {
        sourceFile: ORDERS,
        sourceLine: 7,
        action: "discarded",
        reason: "duplicate_item",
      },
      {
        sourceFile: ORDERS,
        sourceLine: 8,
        action: "pending",
        reason: "customer_unmatched",
      },
      {
        sourceFile: TITLES,
        sourceLine: 2,
        action: "loaded",
        reason: "accepted",
      },
      {
        sourceFile: TITLES,
        sourceLine: 3,
        action: "corrected",
        reason: "installment_format",
      },
      {
        sourceFile: TITLES,
        sourceLine: 3,
        action: "corrected",
        reason: "money_format",
      },
      {
        sourceFile: TITLES,
        sourceLine: 3,
        action: "loaded",
        reason: "accepted",
      },
    ],
    counts: [
      {
        sourceFile: CUSTOMERS,
        read: 2,
        loaded: 1,
        discarded: 0,
        pending: 1,
        corrected: 0,
      },
      {
        sourceFile: ORDERS,
        read: 4,
        loaded: 2,
        discarded: 1,
        pending: 1,
        corrected: 1,
      },
      {
        sourceFile: TITLES,
        read: 2,
        loaded: 2,
        discarded: 0,
        pending: 0,
        corrected: 1,
      },
    ],
  };
}

const problemLines = [
  {
    sourceFile: CUSTOMERS,
    sourceLine: 3,
    action: "pending",
    reason: "customer_unmatched",
  },
  {
    sourceFile: ORDERS,
    sourceLine: 6,
    action: "corrected",
    reason: "customer_from_order",
  },
  {
    sourceFile: ORDERS,
    sourceLine: 7,
    action: "discarded",
    reason: "duplicate_item",
  },
  {
    sourceFile: ORDERS,
    sourceLine: 8,
    action: "pending",
    reason: "customer_unmatched",
  },
  {
    sourceFile: TITLES,
    sourceLine: 3,
    action: "corrected",
    reason: "installment_format",
  },
  {
    sourceFile: TITLES,
    sourceLine: 3,
    action: "corrected",
    reason: "money_format",
  },
];

const expectedFiles = [
  {
    sourceFile: CUSTOMERS,
    read: 2,
    loaded: 1,
    corrected: 0,
    discarded: 0,
    pending: 1,
    problems: [{ action: "pending", reason: "customer_unmatched", count: 1 }],
  },
  {
    sourceFile: ORDERS,
    read: 4,
    loaded: 2,
    corrected: 1,
    discarded: 1,
    pending: 1,
    problems: [
      { action: "corrected", reason: "customer_from_order", count: 1 },
      { action: "discarded", reason: "duplicate_item", count: 1 },
      { action: "pending", reason: "customer_unmatched", count: 1 },
    ],
  },
  {
    sourceFile: TITLES,
    read: 2,
    loaded: 2,
    corrected: 1,
    discarded: 0,
    pending: 0,
    problems: [
      { action: "corrected", reason: "installment_format", count: 1 },
      { action: "corrected", reason: "money_format", count: 1 },
    ],
  },
];

async function read(path: string, query: Record<string, string> = {}) {
  const response = await request(app)
    .get(`/api/v1/history-load/${path}`)
    .query(query)
    .set("Authorization", `Bearer ${adminToken}`)
    .expect(200);
  return response.body as Record<string, unknown> & {
    run: { id: number; generation: string | null } | null;
    files: {
      sourceFile: string;
      read: number;
      loaded: number;
      corrected: number;
      discarded: number;
      pending: number;
      problems: { action: string; reason: string; count: number }[];
    }[];
    items: unknown[];
    total: number;
  };
}

it("reports exactly what the S2-10 writer stored for the generation", async () => {
  const generation = prepared();

  expect(await writePreparedHistory(db(), generation)).toBe("completed");
  const report = await read("report");
  const issues = await read("issues");

  expect(report.run).toMatchObject({
    id: 1,
    generation: generation.generationDigest,
  });
  expect(report.files).toEqual(expectedFiles);
  for (const file of report.files) {
    const counts = generation.counts.find(
      (row) => row.sourceFile === file.sourceFile,
    );
    expect(file).toMatchObject({ ...counts, problems: file.problems });
    for (const problem of file.problems)
      expect(problem.count).toBe(
        generation.issues.filter(
          (row) =>
            row.sourceFile === file.sourceFile &&
            row.action === problem.action &&
            row.reason === problem.reason,
        ).length,
      );
  }
  // Two correction reasons on one title line count once in "corrected" and
  // once in each reason.
  expect(report.files[2]?.corrected).toBe(1);
  expect(JSON.stringify(report)).not.toMatch(/accepted|"action":"loaded"/);

  expect(issues).toEqual({
    run: { id: 1, generation: generation.generationDigest },
    items: problemLines,
    page: 1,
    pageSize: 50,
    total: generation.issues.filter((row) => row.action !== "loaded").length,
  });
  expect((await read("issues", { type: "customer_unmatched" })).items).toEqual(
    problemLines.filter((row) => row.reason === "customer_unmatched"),
  );
  expect((await read("issues", { file: TITLES })).total).toBe(2);
});

it("reports the same summary and list after a second load of the same generation", async () => {
  const generation = prepared();

  expect(await writePreparedHistory(db(), generation)).toBe("completed");
  const firstReport = await read("report");
  const firstIssues = await read("issues");
  expect(await writePreparedHistory(db(), generation)).toBe("completed");
  const secondReport = await read("report");
  const secondIssues = await read("issues");

  expect(firstReport.run?.id).toBe(1);
  expect(secondReport.run).toMatchObject({
    id: 2,
    generation: generation.generationDigest,
  });
  expect(secondReport.files).toEqual(firstReport.files);
  expect(secondReport.files).toEqual(expectedFiles);
  expect(secondIssues).toEqual({
    ...firstIssues,
    run: { ...firstIssues.run, id: 2 },
  });
  expect(secondIssues.total).toBe(problemLines.length);
  expect(await db().historyLoadIssue.count()).toBe(generation.issues.length);
});
