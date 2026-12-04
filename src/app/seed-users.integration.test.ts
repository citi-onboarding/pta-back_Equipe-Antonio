import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

import request from "supertest";
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { createApp } from "./create-app.js";

const prismaCli = "node_modules/prisma/build/index.js";
const sellerEmail = "vendedor.teste@distrilux.com";
const managerEmailInput = "Gerente.Teste@distrilux.com";
const managerEmail = "gerente.teste@distrilux.com";

describe("test user seed", () => {
  let container: StartedTestContainer | undefined;
  let database: Database;
  let databaseUrl: string;
  let app: ReturnType<typeof createApp>;
  const password = randomBytes(24).toString("base64url");

  beforeAll(async () => {
    container = await new GenericContainer("postgres:17-alpine")
      .withEnvironment({
        POSTGRES_USER: "postgres",
        POSTGRES_PASSWORD: "postgres",
        POSTGRES_DB: "integration",
      })
      .withExposedPorts(5432)
      .withWaitStrategy(
        Wait.forLogMessage(/database system is ready to accept connections/, 2),
      )
      .start();

    const connectionString = new URL(
      "postgresql://postgres:postgres@localhost/integration",
    );
    connectionString.hostname = container.getHost();
    connectionString.port = String(container.getMappedPort(5432));
    databaseUrl = connectionString.href;
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
    });
    database = createDatabase(databaseUrl);
    // The seed also writes the demo contracts, which need the ERP customers
    // C0001 to C0006 (loaded by pnpm sync:erp outside the tests).
    for (const erpCode of [
      "C0001",
      "C0002",
      "C0003",
      "C0004",
      "C0005",
      "C0006",
    ]) {
      await database.customer.create({
        data: {
          erpCode,
          companyName: `Fictional Company ${erpCode}`,
          cnpj: "00000000000100",
          city: "Recife",
          state: "PE",
          segment: "Revenda",
          creditLimitCents: 5_000_000,
          sellerCode: "Seller One",
          registeredOn: new Date("2026-01-01T00:00:00Z"),
          status: "ATIVO",
          erpUpdatedAt: new Date("2026-11-24T00:00:00Z"),
        },
      });
    }
    app = createApp({
      database,
      environment: parseEnvironment({
        NODE_ENV: "test",
        DATABASE_URL: databaseUrl,
        LOG_LEVEL: "silent",
      }),
    });
  });

  beforeEach(async () => {
    await database.user.deleteMany();
  });

  afterAll(async () => {
    try {
      await database?.$disconnect();
    } finally {
      await container?.stop();
    }
  });

  function runSeed(seedPassword: string | undefined, nodeEnv = "test") {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DATABASE_URL: databaseUrl,
      DOTENV_CONFIG_PATH: "tests/seed-integration-no-dotenv",
      SEED_DEFAULT_PASSWORD: seedPassword,
      NODE_ENV: nodeEnv,
      TRUST_PROXY_HOPS: "0",
    };
    if (seedPassword === undefined) delete env.SEED_DEFAULT_PASSWORD;

    const result = spawnSync(process.execPath, [prismaCli, "db", "seed"], {
      env,
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    return result;
  }

  it("refuses to seed users in production", async () => {
    const result = runSeed(password, "production");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/seed.*production|production.*seed/iu);
    expect(await database.user.count()).toBe(0);
  });

  it("creates four users that can sign in with the environment password", async () => {
    expect(runSeed(password).status).toBe(0);

    const users = await database.user.findMany({ orderBy: { role: "asc" } });
    expect(users.map(({ role }) => role)).toEqual([
      "SELLER",
      "MANAGER",
      "FINANCE",
      "ADMIN",
    ]);
    expect(users[0]?.email).toBe(sellerEmail);
    expect(new Set(users.map(({ passwordHash }) => passwordHash)).size).toBe(4);

    for (const { id, email, role, passwordHash } of users) {
      expect(passwordHash).toMatch(/^scrypt-v1\$[a-f0-9]{32}\$[a-f0-9]{128}$/u);
      const response = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password })
        .expect(200);
      expect(response.body.user).toEqual({ id, email, role });
    }
  });

  it("normalizes a mixed-case email from the account list before storing it", async () => {
    const result = runSeed(password);
    expect(result.status, result.stderr).toBe(0);

    const manager = await database.user.findUnique({
      where: { email: managerEmail },
    });
    expect(manager?.role).toBe("MANAGER");
    const response = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: managerEmailInput, password })
      .expect(200);
    expect(response.body.user.email).toBe(managerEmail);
  });

  it("preserves users and their credentials when the seed runs again", async () => {
    expect(runSeed(password).status).toBe(0);
    const original = await database.user.findMany({
      orderBy: { email: "asc" },
    });
    expect(original).toHaveLength(4);

    expect(runSeed(randomBytes(24).toString("base64url")).status).toBe(0);
    expect(await database.user.findMany({ orderBy: { email: "asc" } })).toEqual(
      original,
    );
  });

  it("assigns a portfolio code only to the test seller", async () => {
    expect(runSeed(password).status).toBe(0);

    const assignments = await database.user.findMany({
      select: { email: true, role: true, sellerCode: true },
    });
    expect(assignments).toHaveLength(4);
    expect(assignments.find(({ email }) => email === sellerEmail)).toEqual({
      email: sellerEmail,
      role: "SELLER",
      sellerCode: "Juliana Freitas",
    });
    expect(
      assignments
        .filter(({ role }) => role !== "SELLER")
        .map((user) => user.sellerCode),
    ).toEqual([null, null, null]);
  });

  it.each([
    ["unset", undefined],
    ["blank", "   "],
    ["shorter than 16 characters", "a".repeat(15)],
    ["15 characters padded with spaces", ` ${"a".repeat(15)} `],
  ])(
    "fails without creating users when the password is %s",
    async (_label, input) => {
      const result = runSeed(input);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("SEED_DEFAULT_PASSWORD");
      expect(await database.user.count()).toBe(0);
    },
  );
});
