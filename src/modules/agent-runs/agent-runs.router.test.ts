import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { problemHandler } from "../../shared/http/problem.js";
import { createAgentRunsRouter } from "./agent-runs.router.js";

const runId = "33333333-3333-4333-8333-333333333333";
const documentId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const run = {
  id: runId,
  userId,
  documentId,
  purpose: "document_triage",
  startedAt: new Date("2026-12-01T12:00:00.000Z"),
  endedAt: new Date("2026-12-01T12:00:06.200Z"),
  status: "completed" as const,
  model: "synthetic-model",
  inputTokens: 4_120,
  outputTokens: 310,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  estimatedCostMicros: 22_680,
  reservedMicros: 0,
  errorKind: null,
};
const step = {
  position: 1,
  kind: "reading",
  toolName: null,
  summary: "Started reading the submitted document.",
  allowed: null,
  createdAt: new Date("2026-12-01T12:00:00.100Z"),
};

function setup() {
  const reader = {
    list: vi.fn().mockResolvedValue({ items: [run], total: 1 }),
    find: vi.fn().mockResolvedValue({ ...run, steps: [step] }),
    spending: vi
      .fn()
      .mockResolvedValue({ estimatedSpentMicros: 22_680, reservedMicros: 0 }),
  };
  const app = express();
  app.use((req, res, next) => {
    const role = req.get("x-test-role");
    if (role)
      res.locals.authenticatedUser = {
        id: "test-user",
        email: "test@example.test",
        role: role as "ADMIN" | "SELLER" | "MANAGER" | "FINANCE",
      };
    next();
  });
  app.use("/api/v1/agent-runs", createAgentRunsRouter(reader, 18_000_000));
  app.use(problemHandler);
  return { app, reader };
}

describe("agent run reading", () => {
  it("lists safe run metadata and spending for ADMIN", async () => {
    const { app, reader } = setup();
    const response = await request(app)
      .get("/api/v1/agent-runs")
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(reader.list).toHaveBeenCalledWith({ page: 1, pageSize: 20 });
    expect(response.body).toMatchObject({
      page: 1,
      pageSize: 20,
      total: 1,
      estimatedSpentMicros: 22_680,
      spendLimitMicros: 18_000_000,
    });
    expect(response.body.items[0]).toMatchObject({
      id: runId,
      documentId,
      inputTokens: 4_120,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      estimatedCostMicros: 22_680,
    });
    expect(response.text).not.toContain("content");
  });

  it("shows the open reservation of a running run and of the total", async () => {
    const { app, reader } = setup();
    reader.find.mockResolvedValue({
      ...run,
      status: "running",
      endedAt: null,
      reservedMicros: 1_000_000,
      steps: [],
    });
    reader.spending.mockResolvedValue({
      estimatedSpentMicros: 22_680,
      reservedMicros: 977_320,
    });
    const response = await request(app)
      .get(`/api/v1/agent-runs/${runId}`)
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.body.run).toMatchObject({ reservedMicros: 1_000_000 });
    expect(response.body).toMatchObject({
      estimatedSpentMicros: 22_680,
      reservedMicros: 977_320,
    });
  });

  it("shows who asked for each run, as an identifier only", async () => {
    const { app } = setup();

    const response = await request(app)
      .get("/api/v1/agent-runs")
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.body.items[0].userId).toBe(userId);
  });

  it("shows a refusal made before any document was stored", async () => {
    const { app, reader } = setup();
    reader.find.mockResolvedValue({
      ...run,
      documentId: null,
      status: "refused",
      errorKind: "spend_limit",
      steps: [],
    });

    const response = await request(app)
      .get(`/api/v1/agent-runs/${runId}`)
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.body.run).toMatchObject({
      documentId: null,
      status: "refused",
    });
  });

  it("shows cache counts together with a priced cost", async () => {
    const { app, reader } = setup();
    reader.find.mockResolvedValue({
      ...run,
      cacheCreationInputTokens: 2,
      cacheReadInputTokens: 3,
      steps: [],
    });
    const response = await request(app)
      .get(`/api/v1/agent-runs/${runId}`)
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.body.run).toMatchObject({
      cacheCreationInputTokens: 2,
      cacheReadInputTokens: 3,
      estimatedCostMicros: 22_680,
    });
    expect(response.body).not.toHaveProperty("hasUnpricedUsage");
  });

  it("reads ordered safe steps in the detail", async () => {
    const { app } = setup();
    const response = await request(app)
      .get(`/api/v1/agent-runs/${runId}`)
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.body.run.steps).toEqual([
      expect.objectContaining({
        position: 1,
        kind: "reading",
        summary: step.summary,
      }),
    ]);
    expect(response.body).toMatchObject({
      estimatedSpentMicros: 22_680,
      spendLimitMicros: 18_000_000,
    });
  });

  it.each(["SELLER", "MANAGER", "FINANCE"])(
    "refuses %s on both routes",
    async (role) => {
      const { app, reader } = setup();
      await request(app)
        .get("/api/v1/agent-runs")
        .set("x-test-role", role)
        .expect(403);
      await request(app)
        .get(`/api/v1/agent-runs/${runId}`)
        .set("x-test-role", role)
        .expect(403);
      expect(reader.list).not.toHaveBeenCalled();
      expect(reader.find).not.toHaveBeenCalled();
    },
  );

  it("refuses an anonymous caller before reading", async () => {
    const { app, reader } = setup();
    await request(app).get("/api/v1/agent-runs").expect(401);
    expect(reader.list).not.toHaveBeenCalled();
  });

  it("lists and reads runs across document_triage, order_extraction, and contract_extraction", async () => {
    const { app, reader } = setup();
    const purposes = [
      "document_triage",
      "order_extraction",
      "contract_extraction",
    ] as const;
    const runs = purposes.map((purpose, index) => ({
      ...run,
      id: `33333333-3333-4333-8333-33333333333${String(index + 1)}`,
      purpose,
    }));
    reader.list.mockResolvedValue({ items: runs, total: runs.length });

    const listResponse = await request(app)
      .get("/api/v1/agent-runs")
      .set("x-test-role", "ADMIN")
      .expect(200);
    expect(
      listResponse.body.items.map((item: { purpose: string }) => item.purpose),
    ).toEqual([...purposes]);

    for (const candidate of runs) {
      reader.find.mockResolvedValueOnce({ ...candidate, steps: [step] });
      const detailResponse = await request(app)
        .get(`/api/v1/agent-runs/${candidate.id}`)
        .set("x-test-role", "ADMIN")
        .expect(200);
      expect(detailResponse.body.run.purpose).toBe(candidate.purpose);
    }
  });

  it("validates pagination and IDs, and returns 404 for a missing ID", async () => {
    const { app, reader } = setup();
    await request(app)
      .get("/api/v1/agent-runs?page=0")
      .set("x-test-role", "ADMIN")
      .expect(400);
    await request(app)
      .get("/api/v1/agent-runs?pageSize=101")
      .set("x-test-role", "ADMIN")
      .expect(400);
    await request(app)
      .get("/api/v1/agent-runs/not-a-uuid")
      .set("x-test-role", "ADMIN")
      .expect(400);
    reader.find.mockResolvedValue(null);
    await request(app)
      .get(`/api/v1/agent-runs/${runId}`)
      .set("x-test-role", "ADMIN")
      .expect(404);
  });
});
