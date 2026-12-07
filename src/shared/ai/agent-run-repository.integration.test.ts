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
  // Every run belongs to a user who exists.
  await database.user.create({
    data: {
      id: userId,
      email: "agent-run-repository@example.test",
      passwordHash: "not-used",
      role: "SELLER",
    },
  });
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
    reservedMicros: 0,
  });
});

it("includes in-progress usage, cached tokens included, in spending", async () => {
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
    reservedMicros: 0,
  });
  await repository.recordUsage(id, {
    model: "synthetic-model",
    inputTokens: 10,
    outputTokens: 2,
    cacheCreationInputTokens: 100,
    cacheReadInputTokens: 0,
    estimatedCostMicros: 580,
  });
  expect(await repository.spending()).toEqual({
    estimatedSpentMicros: 760,
    reservedMicros: 0,
  });
  expect(await repository.find(id)).toMatchObject({
    cacheCreationInputTokens: 100,
    estimatedCostMicros: 760,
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
    model: "synthetic-model",
    logger: { warn: () => undefined },
    prices: {
      inputPerMtokMicros: 4_000_000,
      outputPerMtokMicros: 20_000_000,
      cacheWritePerMtokMicros: 5_000_000,
      cacheReadPerMtokMicros: 200_000,
    },
    spendLimitMicros: 18_000_000,
    reserveMicros: 1_000_000,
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
        userId,
        purpose: "document_triage",
        startedAt: fixedDate,
        status: "completed",
      },
      {
        id: "00000000-0000-4000-8000-000000000002",
        documentId,
        userId,
        purpose: "document_triage",
        startedAt: fixedDate,
        status: "completed",
      },
      {
        id: "00000000-0000-4000-8000-000000000003",
        documentId,
        userId,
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

it("refuses a stored cost that is null or negative", async () => {
  const repository = createAgentRunRepository(connected());
  const id = await repository.open({
    documentId,
    userId,
    purpose: "document_triage",
    status: "running",
    errorKind: null,
  });
  await expect(
    connected()
      .$executeRaw`UPDATE agent_runs SET estimated_cost_micros = NULL WHERE id = ${id}::uuid`,
  ).rejects.toThrow();
  await expect(
    connected()
      .$executeRaw`UPDATE agent_runs SET estimated_cost_micros = -1 WHERE id = ${id}::uuid`,
  ).rejects.toThrow();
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

const budget = {
  documentId,
  userId,
  purpose: "document_triage",
  reserveMicros: 1_000_000,
  limitMicros: 18_000_000,
};

async function alreadySpent(micros: number) {
  await connected().agentRun.create({
    data: {
      documentId,
      userId,
      purpose: "document_triage",
      status: "completed",
      estimatedCostMicros: BigInt(micros),
    },
  });
}

it("opens only one of the runs asked for at the same time near the limit", async () => {
  const repository = createAgentRunRepository(connected());
  // Room for one reservation and a half.
  await alreadySpent(18_000_000 - 1_500_000);

  const admissions = await Promise.all(
    Array.from({ length: 5 }, () => repository.openWithinBudget(budget)),
  );

  expect(admissions.map((admission) => admission.status).sort()).toEqual([
    "refused",
    "refused",
    "refused",
    "refused",
    "running",
  ]);
  const refused = await connected().agentRun.findMany({
    where: { status: "refused" },
  });
  expect(refused).toHaveLength(4);
  for (const run of refused) {
    expect(run).toMatchObject({ errorKind: "spend_limit", reservedMicros: 0n });
    expect(run.endedAt).toBeInstanceOf(Date);
  }
  expect(await repository.spending()).toEqual({
    estimatedSpentMicros: 16_500_000,
    reservedMicros: 1_000_000,
  });
});

it("opens a run whose reservation fits exactly", async () => {
  const repository = createAgentRunRepository(connected());
  await alreadySpent(17_000_000);

  await expect(repository.openWithinBudget(budget)).resolves.toMatchObject({
    status: "running",
  });
});

it("counts the larger of cost and reservation, and releases it on finish", async () => {
  const repository = createAgentRunRepository(connected());
  const admission = await repository.openWithinBudget(budget);
  if (admission.status !== "running") throw new Error("not opened");
  const counted = {
    model: "synthetic-model",
    inputTokens: 1,
    outputTokens: 1,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
  };
  await repository.recordUsage(admission.id, {
    ...counted,
    estimatedCostMicros: 300_000,
  });

  expect(await repository.spending()).toEqual({
    estimatedSpentMicros: 300_000,
    reservedMicros: 700_000,
  });
  expect(await repository.find(admission.id)).toMatchObject({
    reservedMicros: 1_000_000,
  });

  // Past its reservation, the run counts what it cost.
  await repository.recordUsage(admission.id, {
    ...counted,
    estimatedCostMicros: 900_000,
  });
  expect(await repository.spending()).toEqual({
    estimatedSpentMicros: 1_200_000,
    reservedMicros: 0,
  });

  await repository.finish(admission.id, {
    status: "failed",
    errorKind: "run_budget_exceeded",
  });
  expect(await repository.find(admission.id)).toMatchObject({
    reservedMicros: 0,
    errorKind: "run_budget_exceeded",
  });
});

it("keeps counting what a finished run could not record", async () => {
  const repository = createAgentRunRepository(connected());
  const admission = await repository.openWithinBudget(budget);
  if (admission.status !== "running") throw new Error("not opened");

  await repository.finish(admission.id, {
    status: "failed",
    errorKind: "recording_error",
    heldMicros: 1_800_000,
  });

  expect(await repository.find(admission.id)).toMatchObject({
    status: "failed",
    estimatedCostMicros: 0,
    reservedMicros: 1_800_000,
  });
  expect(await repository.spending()).toEqual({
    estimatedSpentMicros: 0,
    reservedMicros: 1_800_000,
  });
  // 1.8 held plus one new reservation of 1.0 does not fit a limit of 2.0.
  expect(
    await repository.openWithinBudget({ ...budget, limitMicros: 2_000_000 }),
  ).toEqual({ status: "refused" });
});

it("refuses a negative reservation in the database", async () => {
  const repository = createAgentRunRepository(connected());
  const admission = await repository.openWithinBudget(budget);
  if (admission.status !== "running") throw new Error("not opened");

  await expect(
    connected()
      .$executeRaw`UPDATE agent_runs SET reserved_micros = -1 WHERE id = ${admission.id}::uuid`,
  ).rejects.toThrow();
});

it.each([
  "spend_limit",
  "recording_error",
  "invalid_usage",
  "invalid_output",
  "unknown_tool",
  "unexpected",
  "refusal",
  "truncated",
  "too_many_tool_calls",
  "too_many_turns",
  "run_budget_exceeded",
  "auth",
  "forbidden",
  "not_found",
  "rate_limited",
  "timeout",
  "connection",
  "bad_request",
  "provider_error",
  "tool_failed",
])("stores the error kind %s", async (errorKind) => {
  const repository = createAgentRunRepository(connected());
  const admission = await repository.openWithinBudget(budget);
  if (admission.status !== "running") throw new Error("not opened");

  await repository.finish(admission.id, { status: "failed", errorKind });

  expect(await repository.find(admission.id)).toMatchObject({ errorKind });
});

it("refuses an error kind outside the closed list", async () => {
  const repository = createAgentRunRepository(connected());
  const admission = await repository.openWithinBudget(budget);
  if (admission.status !== "running") throw new Error("not opened");

  await expect(
    repository.finish(admission.id, {
      status: "failed",
      errorKind: "unsupported_cache_usage",
    }),
  ).rejects.toThrow();
});

const preCheck = {
  userId,
  purpose: "document_triage",
  reserveMicros: 1_000_000,
  limitMicros: 18_000_000,
};

it("records nothing when one more run fits the budget", async () => {
  const repository = createAgentRunRepository(connected());
  await alreadySpent(17_000_000);

  await expect(repository.checkBudget(preCheck)).resolves.toBe("fits");
  expect(await connected().agentRun.count()).toBe(1);
});

it("records a refusal without a document when no run fits", async () => {
  const repository = createAgentRunRepository(connected());
  await alreadySpent(17_000_001);

  await expect(repository.checkBudget(preCheck)).resolves.toBe("refused");

  const refused = await connected().agentRun.findFirstOrThrow({
    where: { status: "refused" },
  });
  expect(refused).toMatchObject({
    documentId: null,
    errorKind: "spend_limit",
    reservedMicros: 0n,
    estimatedCostMicros: 0n,
  });
  expect(await repository.find(refused.id)).toMatchObject({
    documentId: null,
  });
});

it("stores the reduced name of a denied tool and nothing outside the charset", async () => {
  const repository = createAgentRunRepository(connected());
  const admission = await repository.openWithinBudget(budget);
  if (admission.status !== "running") throw new Error("not opened");
  const step = {
    kind: "tool",
    summary: "Denied an undeclared tool.",
    allowed: false,
  };

  await repository.recordStep(admission.id, {
    ...step,
    toolName: "sendOrderToErp",
  });

  for (const toolName of ["send order", "a".repeat(65), ""]) {
    await expect(
      repository.recordStep(admission.id, { ...step, toolName }),
    ).rejects.toThrow();
  }
  const run = await repository.find(admission.id);
  expect(run?.steps.map((stored) => stored.toolName)).toEqual([
    "sendOrderToErp",
  ]);
});

it("keeps who asked for each run, whatever its outcome", async () => {
  const repository = createAgentRunRepository(connected());
  const admission = await repository.openWithinBudget(budget);
  if (admission.status !== "running") throw new Error("not opened");
  await alreadySpent(18_000_000);
  await repository.checkBudget(preCheck);

  const { items } = await repository.list({ page: 1, pageSize: 20 });

  expect(items).toHaveLength(3);
  expect(items.map((run) => run.userId)).toEqual([userId, userId, userId]);
});

it("refuses a run of an unknown user, and keeps a user who has runs", async () => {
  const repository = createAgentRunRepository(connected());

  await expect(
    repository.openWithinBudget({
      ...budget,
      userId: "99999999-9999-4999-8999-999999999999",
    }),
  ).rejects.toThrow();
  await repository.openWithinBudget(budget);
  await expect(
    connected().user.delete({ where: { id: userId } }),
  ).rejects.toThrow();
  expect(await connected().user.count({ where: { id: userId } })).toBe(1);
});

it("recovers an inactive run once while concurrent admissions compete for the released reservation", async () => {
  const db = connected();
  const repository = createAgentRunRepository(db);
  const [clock] = await db.$queryRaw<
    { now: Date }[]
  >`SELECT clock_timestamp() AS now`;
  if (!clock) throw new Error("Expected the database clock.");
  const startedAt = new Date(clock.now.getTime() - 11 * 60_000);
  const recent = await db.agentRun.create({
    data: {
      userId,
      documentId,
      purpose: "document_triage",
      status: "running",
      startedAt: new Date(clock.now.getTime() - 9.5 * 60_000),
      reservedMicros: 20_000,
    },
  });
  const old = await db.agentRun.create({
    data: {
      userId,
      documentId,
      purpose: "document_triage",
      status: "running",
      startedAt,
      reservedMicros: 900_000,
      estimatedCostMicros: 100_000,
    },
  });
  await db.agentRun.create({
    data: {
      userId,
      documentId,
      purpose: "document_triage",
      status: "running",
      startedAt,
      reservedMicros: 100_000,
      steps: {
        create: {
          position: 1,
          kind: "reading",
          summary: "Authorized a model call.",
        },
      },
    },
  });
  await db.agentRun.create({
    data: {
      userId,
      documentId,
      purpose: "document_triage",
      status: "failed",
      startedAt,
      reservedMicros: 100_000,
      errorKind: "recording_error",
    },
  });
  const admission = {
    userId,
    documentId,
    purpose: "document_triage",
    reserveMicros: 900_000,
    limitMicros: 1_220_000,
  };
  const outcomes = await Promise.all([
    repository.openWithinBudget(admission),
    repository.openWithinBudget(admission),
  ]);
  expect(outcomes.map(({ status }) => status).sort()).toEqual([
    "refused",
    "running",
  ]);
  expect(await db.agentRun.count({ where: { status: "running" } })).toBe(3);
  expect(await repository.find(recent.id)).toMatchObject({
    status: "running",
    reservedMicros: 20_000,
  });
  expect(
    await db.agentRun.count({
      where: { errorKind: "recording_error", reservedMicros: 100_000 },
    }),
  ).toBe(1);
  await expect(
    repository.recordStep(old.id, {
      kind: "reading",
      toolName: null,
      allowed: null,
      summary: "Authorized a model call.",
    }),
  ).rejects.toThrow();
  await repository.recordUsage(old.id, {
    model: "synthetic-model",
    inputTokens: 1,
    outputTokens: 1,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    estimatedCostMicros: 25,
  });
  await expect(
    repository.finish(old.id, { status: "completed", errorKind: null }),
  ).rejects.toThrow();
  expect(await repository.find(old.id)).toMatchObject({
    status: "failed",
    errorKind: "abandoned",
    reservedMicros: 0,
    estimatedCostMicros: 100_025,
  });
});

it("keeps the exact inactivity boundary and recovers only a strictly older run", async () => {
  const db = connected();
  const now = new Date("2026-12-07T12:00:00.000Z");
  const repository = createAgentRunRepository(db, undefined, () =>
    Promise.resolve(now),
  );
  async function seed(ageMs: number) {
    return db.agentRun.create({
      data: {
        purpose: "document_triage",
        startedAt: new Date(now.getTime() - ageMs),
        userId,
        documentId,
        status: "running",
        reservedMicros: 100_000,
      },
    });
  }
  const boundary = await seed(600_000);
  const inactive = await seed(600_001);
  await repository.checkBudget({
    userId,
    purpose: "document_triage",
    reserveMicros: 800_000,
    limitMicros: 900_000,
  });
  expect(await repository.find(boundary.id)).toMatchObject({
    status: "running",
    reservedMicros: 100_000,
  });
  expect(await repository.find(inactive.id)).toMatchObject({
    status: "failed",
    errorKind: "abandoned",
    reservedMicros: 0,
  });
});

it("preserves a hold when a worker reports received but uncounted usage after recovery", async () => {
  const db = connected();
  const repository = createAgentRunRepository(db);
  const run = await db.agentRun.create({
    data: {
      purpose: "document_triage",
      userId,
      documentId,
      status: "failed",
      endedAt: new Date("2026-12-07T12:00:00.000Z"),
      errorKind: "abandoned",
      reservedMicros: 0,
    },
  });
  for (const heldMicros of [900_000, 700_000]) {
    await expect(
      repository.finish(run.id, {
        status: "failed",
        errorKind: "invalid_usage",
        heldMicros,
      }),
    ).rejects.toThrow();
  }
  expect(await repository.find(run.id)).toMatchObject({
    status: "failed",
    errorKind: "abandoned",
    reservedMicros: 900_000,
    endedAt: run.endedAt,
  });
  await expect(
    repository.checkBudget({
      userId,
      purpose: "document_triage",
      reserveMicros: 500_000,
      limitMicros: 1_000_000,
    }),
  ).resolves.toBe("refused");
});

it("keeps activity that commits while recovery is waiting to lock the run", async () => {
  const db = connected();
  const [clock] = await db.$queryRaw<
    { now: Date }[]
  >`SELECT clock_timestamp() AS now`;
  if (!clock) throw new Error("Expected the database clock.");
  const run = await db.agentRun.create({
    data: {
      userId,
      documentId,
      purpose: "document_triage",
      status: "running",
      startedAt: new Date(clock.now.getTime() - 11 * 60_000),
      reservedMicros: 200_000,
    },
  });
  const repository = createAgentRunRepository(db);
  let signalLocked!: () => void;
  let signalRelease!: () => void;
  const locked = new Promise<void>((resolve) => {
    signalLocked = resolve;
  });
  const release = new Promise<void>((resolve) => {
    signalRelease = resolve;
  });
  const progress = db.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT id FROM agent_runs WHERE id = ${run.id}::uuid FOR UPDATE`;
    signalLocked();
    await release;
    await transaction.agentRunStep.create({
      data: {
        runId: run.id,
        position: 1,
        kind: "reading",
        summary: "Authorized a model call.",
      },
    });
  });
  await Promise.race([locked, progress]);
  const admission = repository.checkBudget({
    userId,
    purpose: "document_triage",
    reserveMicros: 900_000,
    limitMicros: 1_000_000,
  });
  try {
    await expect
      .poll(
        async () => {
          const [activity] = await db.$queryRaw<{ waiting: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%FOR UPDATE OF run%'
        ) AS waiting
      `;
          return activity?.waiting;
        },
        { timeout: 2_000 },
      )
      .toBe(true);
  } finally {
    signalRelease();
    await Promise.allSettled([progress, admission]);
  }
  await progress;
  await expect(admission).resolves.toBe("refused");
  expect(await repository.find(run.id)).toMatchObject({
    status: "running",
    reservedMicros: 200_000,
  });
});
