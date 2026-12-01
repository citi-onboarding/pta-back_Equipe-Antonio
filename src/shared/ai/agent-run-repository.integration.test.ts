import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import { createDatabase, type Database } from "../database/create-database.js";
import { createAiRunGovernance } from "./agent-run-recorder.js";
import { createAgentRunRepository } from "./agent-run-repository.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;
const documentId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

afterEach(async () => {
  await database?.agentRun.deleteMany();
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function connected(): Database {
  if (!database) throw new Error("Database was not started.");
  return database;
}

it("persists a run, ordered safe steps, usage totals and completion", async () => {
  const repository = createAgentRunRepository(connected());
  const id = await repository.open({
    documentId,
    userId,
    purpose: "document_triage",
    status: "running",
    errorKind: null,
  });
  await repository.recordStep(id, {
    kind: "reading",
    toolName: null,
    summary: "Started reading the submitted document.",
    allowed: null,
  });
  await repository.recordStep(id, {
    kind: "tool",
    toolName: "findCustomerByCnpj",
    summary: "Checked a permitted local source.",
    allowed: true,
  });
  await repository.recordUsage(id, {
    model: "synthetic-model",
    inputTokens: 4_120,
    outputTokens: 310,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    estimatedCostMicros: 22_680,
  });
  await repository.finish(id, { status: "completed", errorKind: null });

  const stored = await connected().agentRun.findUnique({
    where: { id },
    include: { steps: { orderBy: { position: "asc" } } },
  });
  expect(stored).not.toBeNull();
  if (!stored) return;
  expect(stored).toMatchObject({
    documentId,
    status: "completed",
    model: "synthetic-model",
    inputTokens: 4_120n,
    outputTokens: 310n,
    estimatedCostMicros: 22_680n,
  });
  expect(stored.endedAt).toBeInstanceOf(Date);
  expect(
    stored.steps.map((step) => [step.position, step.kind, step.allowed]),
  ).toEqual([
    [1, "reading", null],
    [2, "tool", true],
  ]);
  expect(await repository.spending()).toEqual({
    estimatedSpentMicros: 22_680,
    hasUnpricedUsage: false,
  });
});

it("includes in-progress usage in spending and blocks an unknown cache cost", async () => {
  const repository = createAgentRunRepository(connected());
  const id = await repository.open({
    documentId,
    userId,
    purpose: "document_triage",
    status: "running",
    errorKind: null,
  });
  await repository.recordUsage(id, {
    model: "synthetic-model",
    inputTokens: 20,
    outputTokens: 5,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    estimatedCostMicros: 180,
  });
  expect(await repository.spending()).toEqual({
    estimatedSpentMicros: 180,
    hasUnpricedUsage: false,
  });
  await repository.recordUsage(id, {
    model: "synthetic-model",
    inputTokens: 10,
    outputTokens: 2,
    cacheCreationInputTokens: 1,
    cacheReadInputTokens: 0,
    estimatedCostMicros: null,
  });
  expect(await repository.spending()).toEqual({
    estimatedSpentMicros: 180,
    hasUnpricedUsage: true,
  });
});

it("rejects an overlong summary before persistence", async () => {
  const repository = createAgentRunRepository(connected());
  const id = await repository.open({
    documentId,
    userId,
    purpose: "document_triage",
    status: "running",
    errorKind: null,
  });

  await expect(
    repository.recordStep(id, {
      kind: "tool",
      toolName: "unknown_tool",
      summary: "x".repeat(201),
      allowed: false,
    }),
  ).rejects.toThrow();
  expect(await connected().agentRunStep.count({ where: { runId: id } })).toBe(
    0,
  );
});

it("counts Unicode code points at the 200-character summary boundary", async () => {
  const repository = createAgentRunRepository(connected());
  const id = await repository.open({
    documentId,
    userId,
    purpose: "document_triage",
    status: "running",
    errorKind: null,
  });

  await repository.recordStep(id, {
    kind: "reading",
    toolName: null,
    summary: "🧪".repeat(200),
    allowed: null,
  });
  await expect(
    repository.recordStep(id, {
      kind: "reading",
      toolName: null,
      summary: "🧪".repeat(201),
      allowed: null,
    }),
  ).rejects.toThrow();
  expect(await connected().agentRunStep.count({ where: { runId: id } })).toBe(
    1,
  );
});

it("lists newest runs and returns details without document content", async () => {
  const repository = createAgentRunRepository(connected());
  const first = await repository.open({
    documentId,
    userId,
    purpose: "document_triage",
    status: "running",
    errorKind: null,
  });
  const second = await repository.open({
    documentId,
    userId,
    purpose: "document_triage",
    status: "refused",
    errorKind: "spend_limit",
  });
  const list = await repository.list({ page: 1, pageSize: 20 });
  const detail = await repository.find(second);

  expect(list.total).toBe(2);
  expect(list.items.map((run) => run.id)).toContain(first);
  expect(list.items.map((run) => run.id)).toContain(second);
  expect(detail).toMatchObject({
    id: second,
    status: "refused",
    errorKind: "spend_limit",
    steps: [],
  });
  expect(JSON.stringify(detail)).not.toContain("content");
});

it("aggregates multiple model responses in one Postgres run with ordered steps", async () => {
  const repository = createAgentRunRepository(connected());
  const governance = createAiRunGovernance(repository, {
    prices: {
      inputPerMtokMicros: 4_000_000,
      outputPerMtokMicros: 20_000_000,
    },
    spendLimitMicros: 18_000_000,
  });

  await governance.execute({ documentId, userId }, async (events) => {
    await events.recordModelUsage({
      model: "synthetic-model",
      inputTokens: 4_000,
      outputTokens: 300,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    });
    expect(await events.authorizeTool("findCustomerByCnpj", true)).toBe(true);
    await events.recordModelUsage({
      model: "synthetic-model",
      inputTokens: 120,
      outputTokens: 10,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    });
    return { documentType: "order" };
  });

  const list = await repository.list({ page: 1, pageSize: 20 });
  expect(list.total).toBe(1);
  const firstRun = list.items[0];
  expect(firstRun).toMatchObject({
    inputTokens: 4_120,
    outputTokens: 310,
    estimatedCostMicros: 22_680,
    status: "completed",
  });
  if (!firstRun) return;
  const detail = await repository.find(firstRun.id);
  expect(detail?.steps.map((s) => [s.position, s.kind, s.toolName])).toEqual([
    [1, "reading", null],
    [2, "tool", "findCustomerByCnpj"],
    [3, "conclusion", null],
  ]);
});

it("orders newest runs first with deterministic ID tie-breaker and paginates", async () => {
  const repository = createAgentRunRepository(connected());
  const fixedDate = new Date("2026-12-01T12:00:00.000Z");
  await connected().agentRun.createMany({
    data: [
      {
        id: "00000000-0000-4000-8000-000000000001",
        documentId,
        purpose: "document_triage",
        startedAt: fixedDate,
        status: "completed",
      },
      {
        id: "00000000-0000-4000-8000-000000000002",
        documentId,
        purpose: "document_triage",
        startedAt: fixedDate,
        status: "completed",
      },
      {
        id: "00000000-0000-4000-8000-000000000003",
        documentId,
        purpose: "document_triage",
        startedAt: new Date("2026-12-01T13:00:00.000Z"),
        status: "completed",
      },
    ],
  });

  const page1 = await repository.list({ page: 1, pageSize: 2 });
  const page2 = await repository.list({ page: 2, pageSize: 2 });
  expect(page1.total).toBe(3);
  expect(page1.items.map((item) => item.id)).toEqual([
    "00000000-0000-4000-8000-000000000003",
    "00000000-0000-4000-8000-000000000002",
  ]);
  expect(page2.items.map((item) => item.id)).toEqual([
    "00000000-0000-4000-8000-000000000001",
  ]);
});

it("marks unpriced cache read usage with null cost and blocks spending", async () => {
  const repository = createAgentRunRepository(connected());
  const id = await repository.open({
    documentId,
    userId,
    purpose: "document_triage",
    status: "running",
    errorKind: null,
  });
  await repository.recordUsage(id, {
    model: "synthetic-model",
    inputTokens: 10,
    outputTokens: 2,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 4,
    estimatedCostMicros: null,
  });
  expect(await repository.spending()).toEqual({
    estimatedSpentMicros: 0,
    hasUnpricedUsage: true,
  });
  expect(await repository.find(id)).toMatchObject({
    cacheReadInputTokens: 4,
    estimatedCostMicros: null,
  });
});

it("rejects unsafe integer counts before persisting usage", async () => {
  const repository = createAgentRunRepository(connected());
  const id = await repository.open({
    documentId,
    userId,
    purpose: "document_triage",
    status: "running",
    errorKind: null,
  });
  await expect(
    repository.recordUsage(id, {
      model: "synthetic-model",
      inputTokens: Number.MAX_SAFE_INTEGER + 1,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      estimatedCostMicros: 0,
    }),
  ).rejects.toThrow();
});
