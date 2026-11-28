import { createHash, randomBytes } from "node:crypto";

import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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
const tokens = { ADMIN: "", SELLER: "" };

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  for (const role of ["ADMIN", "SELLER"] as const) {
    const user = await database.user.create({
      data: {
        email: `${role.toLowerCase()}@example.com`,
        passwordHash: "not-used-by-these-tests",
        role,
      },
    });
    const token = randomBytes(32).toString("base64url");
    await database.session.create({
      data: {
        userId: user.id,
        expiresAt: new Date(Date.now() + 3_600_000),
        tokenDigest: createHash("sha256").update(token).digest("hex"),
      },
    });
    tokens[role] = token;
  }
  app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      LOG_LEVEL: "silent",
    }),
  });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

it("lets a signed-in seller read the synchronization status", async () => {
  await request(app)
    .get("/api/v1/erp-sync/status")
    .set("Authorization", `Bearer ${tokens.SELLER}`)
    .expect(200, {
      lastSucceededAt: null,
      lastAttemptAt: null,
      lastOutcome: null,
      lastFailureKind: null,
      cooldownUntil: null,
    });
});

it("refuses the synchronization status to an anonymous caller", async () => {
  const response = await request(app)
    .get("/api/v1/erp-sync/status")
    .timeout(2_000)
    .expect(401);
  expect(response.type).toBe("application/problem+json");
});

it("lets a signed-in administrator start a round without the scheduler secret", async () => {
  const response = await request(app)
    .post("/api/v1/erp-sync/run")
    .set("Authorization", `Bearer ${tokens.ADMIN}`)
    .timeout(2_000)
    .expect(503);
  expect(response.type).toBe("application/problem+json");
});

it("refuses the run route to a signed-in seller", async () => {
  const response = await request(app)
    .post("/api/v1/erp-sync/run")
    .set("Authorization", `Bearer ${tokens.SELLER}`)
    .timeout(2_000)
    .expect(403);
  expect(response.type).toBe("application/problem+json");
});

it("refuses an anonymous run request with a problem response", async () => {
  const response = await request(app)
    .post("/api/v1/erp-sync/run")
    .timeout(2_000)
    .expect(401);
  expect(response.type).toBe("application/problem+json");
});

describe("run history route", () => {
  const schedulerSecret = "s".repeat(40);
  const runTokens = { MANAGER: "", FINANCE: "", EXPIRED: "" };
  let historyApp: ReturnType<typeof createApp>;
  let spiedApp: ReturnType<typeof createApp>;
  const readRuns = vi.fn(() => Promise.resolve({ items: [], total: 0 }));

  function connected(): Database {
    if (!database || !postgres) throw new Error("Database was not started.");
    return database;
  }

  async function signIn(
    email: string,
    role: "MANAGER" | "FINANCE" | "ADMIN",
    expiresAt: Date,
  ): Promise<string> {
    const user = await connected().user.create({
      data: { email, passwordHash: "not-used-by-these-tests", role },
    });
    const token = randomBytes(32).toString("base64url");
    await connected().session.create({
      data: {
        userId: user.id,
        expiresAt,
        tokenDigest: createHash("sha256").update(token).digest("hex"),
      },
    });
    return token;
  }

  async function insertRun(
    startedAt: string,
    fields: Partial<{
      kind: string;
      result: string;
      endedAt: string | null;
      failureKind: string | null;
      failureHttpStatus: number | null;
      customersSaved: number;
      productsSaved: number;
      receivablesSaved: number;
      rateLimitWaits: number;
      outageRetries: number;
    }> = {},
  ): Promise<number> {
    const row = {
      kind: "erp_sync",
      result: "completed",
      endedAt: startedAt,
      failureKind: null,
      failureHttpStatus: null,
      customersSaved: 0,
      productsSaved: 0,
      receivablesSaved: 0,
      rateLimitWaits: 0,
      outageRetries: 0,
      ...fields,
    };
    const [inserted] = await connected().$queryRaw<{ id: number }[]>`
      INSERT INTO sync_runs (
        kind, started_at, ended_at, result, failure_kind, failure_http_status,
        customers_saved, products_saved, receivables_saved,
        rate_limit_waits, outage_retries
      ) VALUES (
        ${row.kind}::"SyncRunKind", ${new Date(startedAt)},
        ${row.endedAt === null ? null : new Date(row.endedAt)},
        ${row.result}::"SyncRunResult", ${row.failureKind},
        ${row.failureHttpStatus}, ${row.customersSaved}, ${row.productsSaved},
        ${row.receivablesSaved}, ${row.rateLimitWaits}, ${row.outageRetries}
      ) RETURNING id
    `;
    if (!inserted) throw new Error("Run was not inserted.");
    return inserted.id;
  }

  beforeAll(async () => {
    const until = new Date(Date.now() + 3_600_000);
    runTokens.MANAGER = await signIn("manager@example.com", "MANAGER", until);
    runTokens.FINANCE = await signIn("finance@example.com", "FINANCE", until);
    runTokens.EXPIRED = await signIn(
      "expired-admin@example.com",
      "ADMIN",
      new Date(Date.now() - 60_000),
    );
    const environment = parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres?.url ?? "",
      LOG_LEVEL: "silent",
      SYNC_CRON_SECRET: schedulerSecret,
    });
    historyApp = createApp({ database: connected(), environment });
    spiedApp = createApp({
      database: connected(),
      environment,
      erpSync: { readRuns },
    });
  });

  beforeEach(async () => {
    readRuns.mockClear();
    await connected().$executeRaw`DELETE FROM sync_runs`;
  });

  it("lets an administrator read the run history, newest first, with only the contract fields", async () => {
    const oldest = await insertRun("2026-11-28T10:00:00.000Z", {
      customersSaved: 118,
      productsSaved: 3,
      receivablesSaved: 4,
      rateLimitWaits: 1,
    });
    const failed = await insertRun("2026-11-28T12:00:00.000Z", {
      result: "failed",
      endedAt: "2026-11-28T12:04:00.000Z",
      failureKind: "unavailable",
      failureHttpStatus: 503,
      customersSaved: 20,
      outageRetries: 5,
    });
    const middle = await insertRun("2026-11-28T11:00:00.000Z");

    const response = await request(historyApp)
      .get("/api/v1/erp-sync/runs")
      .set("Authorization", `Bearer ${tokens.ADMIN}`)
      .expect(200);

    const quiet = {
      kind: "erp_sync",
      result: "completed",
      failureKind: null,
      failureHttpStatus: null,
      recordsSaved: { customers: 0, products: 0, receivables: 0, total: 0 },
      rateLimitWaits: 0,
      outageRetries: 0,
    };
    expect(response.body).toEqual({
      items: [
        {
          id: failed,
          kind: "erp_sync",
          startedAt: "2026-11-28T12:00:00.000Z",
          endedAt: "2026-11-28T12:04:00.000Z",
          result: "failed",
          failureKind: "unavailable",
          failureHttpStatus: 503,
          recordsSaved: {
            customers: 20,
            products: 0,
            receivables: 0,
            total: 20,
          },
          rateLimitWaits: 0,
          outageRetries: 5,
        },
        {
          ...quiet,
          id: middle,
          startedAt: "2026-11-28T11:00:00.000Z",
          endedAt: "2026-11-28T11:00:00.000Z",
        },
        {
          ...quiet,
          id: oldest,
          startedAt: "2026-11-28T10:00:00.000Z",
          endedAt: "2026-11-28T10:00:00.000Z",
          recordsSaved: {
            customers: 118,
            products: 3,
            receivables: 4,
            total: 125,
          },
          rateLimitWaits: 1,
        },
      ],
      page: 1,
      pageSize: 20,
      total: 3,
    });
  });

  it("pages through the history and answers an empty page past the end", async () => {
    const ids = [];
    for (const hour of ["09", "10", "11", "12", "13"]) {
      ids.push(await insertRun(`2026-11-28T${hour}:00:00.000Z`));
    }

    const second = await request(historyApp)
      .get("/api/v1/erp-sync/runs?page=2&pageSize=2")
      .set("Authorization", `Bearer ${tokens.ADMIN}`)
      .expect(200);
    const beyond = await request(historyApp)
      .get("/api/v1/erp-sync/runs?page=4&pageSize=2")
      .set("Authorization", `Bearer ${tokens.ADMIN}`)
      .expect(200);

    expect(
      (second.body as { items: { id: number }[] }).items.map(({ id }) => id),
    ).toEqual([ids[2], ids[1]]);
    expect(second.body).toMatchObject({ page: 2, pageSize: 2, total: 5 });
    expect(beyond.body).toEqual({ items: [], page: 4, pageSize: 2, total: 5 });
  });

  it("shows a running round with no end and a history load with its kind", async () => {
    await insertRun("2026-11-28T13:00:00.000Z", {
      kind: "history_load",
      result: "running",
      endedAt: null,
    });
    await insertRun("2026-11-28T14:00:00.000Z", {
      result: "running",
      endedAt: null,
    });

    const response = await request(historyApp)
      .get("/api/v1/erp-sync/runs")
      .set("Authorization", `Bearer ${tokens.ADMIN}`)
      .expect(200);

    expect(response.body).toMatchObject({
      items: [
        { kind: "erp_sync", result: "running", endedAt: null },
        { kind: "history_load", result: "running", endedAt: null },
      ],
      total: 2,
    });
  });

  it("answers an empty history before any round", async () => {
    await request(historyApp)
      .get("/api/v1/erp-sync/runs")
      .set("Authorization", `Bearer ${tokens.ADMIN}`)
      .expect(200, { items: [], page: 1, pageSize: 20, total: 0 });
  });

  it.each(["page=0", "pageSize=0", "pageSize=101", "page=1.5", "page=abc"])(
    "rejects %s with a problem response and reads no record",
    async (query) => {
      const response = await request(spiedApp)
        .get(`/api/v1/erp-sync/runs?${query}`)
        .set("Authorization", `Bearer ${tokens.ADMIN}`)
        .expect(400);

      expect(response.type).toBe("application/problem+json");
      expect(readRuns).not.toHaveBeenCalled();
    },
  );

  it.each(["SELLER", "MANAGER", "FINANCE"] as const)(
    "refuses the history to a signed-in %s and reads no record",
    async (role) => {
      const token = role === "SELLER" ? tokens.SELLER : runTokens[role];
      const response = await request(spiedApp)
        .get("/api/v1/erp-sync/runs")
        .set("Authorization", `Bearer ${token}`)
        .expect(403);

      expect(response.type).toBe("application/problem+json");
      expect(readRuns).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: "no session", headers: (): Record<string, string> => ({}) },
    {
      name: "an invalid token",
      headers: () => ({ Authorization: "Bearer not-a-session" }),
    },
    {
      name: "an expired session",
      headers: () => ({ Authorization: `Bearer ${runTokens.EXPIRED}` }),
    },
    {
      name: "only the scheduler secret",
      headers: () => ({ "X-Sync-Secret": schedulerSecret }),
    },
  ])(
    "refuses the history with $name and reads no record",
    async ({ headers }) => {
      const response = await request(spiedApp)
        .get("/api/v1/erp-sync/runs")
        .set(headers())
        .expect(401);

      expect(response.type).toBe("application/problem+json");
      expect(readRuns).not.toHaveBeenCalled();
    },
  );
});
