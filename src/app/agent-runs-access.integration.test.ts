import { createHash, randomBytes } from "node:crypto";

import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";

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

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let app: ReturnType<typeof createApp>;
const tokens = { ADMIN: "", SELLER: "", MANAGER: "", FINANCE: "" };
let sellerId = "";

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  for (const role of ["ADMIN", "SELLER", "MANAGER", "FINANCE"] as const) {
    const user = await database.user.create({
      data: {
        email: `agent-${role.toLowerCase()}@example.test`,
        passwordHash: "not-used",
        role,
      },
    });
    const token = randomBytes(32).toString("base64url");
    await database.session.create({
      data: {
        userId: user.id,
        tokenDigest: createHash("sha256").update(token).digest("hex"),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    tokens[role] = token;
    if (role === "SELLER") sellerId = user.id;
  }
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

it("mounts the ADMIN run history after session authentication", async () => {
  const response = await request(app)
    .get("/api/v1/agent-runs")
    .set("Authorization", `Bearer ${tokens.ADMIN}`)
    .expect(200);
  expect(response.body).toMatchObject({
    items: [],
    total: 0,
    estimatedSpentMicros: 0,
    spendLimitMicros: 18_000_000,
  });
});

it("rejects non-admin roles and anonymous callers from the mounted routes", async () => {
  for (const role of ["SELLER", "MANAGER", "FINANCE"] as const) {
    await request(app)
      .get("/api/v1/agent-runs")
      .set("Authorization", `Bearer ${tokens[role]}`)
      .expect(403);
    await request(app)
      .get("/api/v1/agent-runs/33333333-3333-4333-8333-333333333333")
      .set("Authorization", `Bearer ${tokens[role]}`)
      .expect(403);
  }
  await request(app).get("/api/v1/agent-runs").expect(401);
  await request(app)
    .get("/api/v1/agent-runs/33333333-3333-4333-8333-333333333333")
    .expect(401);
});

it("serves run details with ordered steps and returns 404/400 on the mounted route", async () => {
  const created = await database?.agentRun.create({
    data: {
      documentId: "11111111-1111-4111-8111-111111111111",
      userId: sellerId,
      purpose: "document_triage",
      status: "completed",
      model: "synthetic-model",
      inputTokens: 100,
      outputTokens: 10,
      estimatedCostMicros: 600,
      steps: {
        create: [
          {
            position: 1,
            kind: "reading",
            toolName: null,
            summary: "Started reading the submitted document.",
            allowed: null,
          },
          {
            position: 2,
            kind: "conclusion",
            toolName: null,
            summary: "Completed the provisional analysis.",
            allowed: null,
          },
        ],
      },
    },
  });

  const detail = await request(app)
    .get(`/api/v1/agent-runs/${created?.id}`)
    .set("Authorization", `Bearer ${tokens.ADMIN}`)
    .expect(200);
  expect(detail.body).toMatchObject({
    estimatedSpentMicros: 600,
    spendLimitMicros: 18_000_000,
    run: {
      id: created?.id,
      userId: sellerId,
      status: "completed",
      steps: [
        { position: 1, kind: "reading" },
        { position: 2, kind: "conclusion" },
      ],
    },
  });

  await request(app)
    .get("/api/v1/agent-runs/44444444-4444-4444-8444-444444444444")
    .set("Authorization", `Bearer ${tokens.ADMIN}`)
    .expect(404);
  await request(app)
    .get("/api/v1/agent-runs/not-a-uuid")
    .set("Authorization", `Bearer ${tokens.ADMIN}`)
    .expect(400);
});

it("lists and reads persisted runs across document_triage, order_extraction, and contract_extraction", async () => {
  const purposes = [
    "document_triage",
    "order_extraction",
    "contract_extraction",
  ] as const;
  const createdIds: { id: string; purpose: (typeof purposes)[number] }[] = [];
  for (const purpose of purposes) {
    const created = await database?.agentRun.create({
      data: {
        documentId: "11111111-1111-4111-8111-111111111111",
        userId: sellerId,
        purpose,
        status: "completed",
        model: "synthetic-model",
        inputTokens: 10,
        outputTokens: 5,
        estimatedCostMicros: 140,
      },
    });
    if (!created) throw new Error("Expected agent run to be created.");
    createdIds.push({ id: created.id, purpose });
  }

  const list = await request(app)
    .get("/api/v1/agent-runs")
    .set("Authorization", `Bearer ${tokens.ADMIN}`)
    .expect(200);
  expect(
    new Set(list.body.items.map((item: { purpose: string }) => item.purpose)),
  ).toEqual(new Set(purposes));

  for (const { id, purpose } of createdIds) {
    const detail = await request(app)
      .get(`/api/v1/agent-runs/${id}`)
      .set("Authorization", `Bearer ${tokens.ADMIN}`)
      .expect(200);
    expect(detail.body.run).toMatchObject({ id, purpose, status: "completed" });
  }
});
