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
