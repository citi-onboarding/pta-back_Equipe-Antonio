import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

import { Writable } from "node:stream";
import * as logging from "../../shared/logging/logger.js";
import { Pool } from "pg";
import request from "supertest";
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import {
  afterAll,
  beforeEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createApp } from "../../app/create-app.js";
import { parseEnvironment } from "../../shared/config/env.js";
import { createDatabase } from "../../shared/database/create-database.js";

import { hashPassword } from "../../shared/security/password.js";

describe("sign-in throttling", () => {
  let container: StartedTestContainer | undefined;
  let database: Pool;
  let databaseUrl: string;

  let client: ReturnType<typeof createDatabase>;
  const email = "seller@example.com",
    password = "integration test password";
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

    execFileSync(
      process.execPath,
      ["node_modules/prisma/build/index.js", "migrate", "deploy"],
      { env: { ...process.env, DATABASE_URL: connectionString.href } },
    );
    databaseUrl = connectionString.href;
    database = new Pool({ connectionString: databaseUrl });
    client = createDatabase(databaseUrl);
    await client.user.create({
      data: {
        email,
        passwordHash: await hashPassword(password),
        role: "SELLER",
      },
    });
  });

  afterAll(async () => {
    try {
      await client?.$disconnect();
      await database?.end();
    } finally {
      await container?.stop();
    }
  });

  beforeEach(async () => {
    await client.session.deleteMany();
    const table = await database.query(
      "SELECT to_regclass('login_attempts') AS name",
    );
    if (table.rows[0].name) await database.query("DELETE FROM login_attempts");
  });
  function build(hops = "0", level = "silent") {
    const app = createApp({
      database: client,
      environment: parseEnvironment({
        NODE_ENV: "test",
        DATABASE_URL: databaseUrl,
        LOG_LEVEL: level,
        TRUST_PROXY_HOPS: hops,
      }),
    });
    return (identifier = email, secret = "wrong", address = "203.0.113.7") =>
      request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", address)
        .send({ email: identifier, password: secret });
  }
  it("creates a keyed counter with a nonnegative constraint and expiry index", async () => {
    const constraints = await database.query(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=to_regclass('login_attempts')",
    );
    expect(constraints.rows.map((row) => row.definition)).toEqual(
      expect.arrayContaining([
        "PRIMARY KEY (key)",
        expect.stringMatching(/CHECK.*failures >= 0/),
      ]),
    );
    const indexes = await database.query(
      "SELECT indexdef FROM pg_indexes WHERE tablename='login_attempts'",
    );
    expect(
      indexes.rows.some((row) => row.indexdef.includes("(window_started_at)")),
    ).toBe(true);
  });
  it("blocks the correct password and stores only digests", async () => {
    const login = build();
    for (let i = 0; i < 5; i++) await login().expect(401);
    const result = await login(email, password).expect(429);
    expect(result.headers["retry-after"]).toMatch(/^[1-9]\d*$/);
    expect(Number(result.headers["retry-after"])).toBeLessThanOrEqual(900);
    expect(await client.session.count()).toBe(0);
    const keys = await database.query(
      "SELECT key FROM login_attempts ORDER BY key",
    );
    expect(keys.rows.map((row) => row.key)).toEqual([
      expect.stringMatching(/^address:[a-f0-9]{64}$/),
      expect.stringMatching(/^email:[a-f0-9]{64}$/),
    ]);
  });
  it("counts all ten simultaneous attempts and blocks exactly five", async () => {
    const login = build();
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => login()),
    );
    expect(responses.filter((r) => r.status === 429)).toHaveLength(5);
    expect(responses.filter((r) => r.status === 401)).toHaveLength(5);
    const rows = await database.query(
      "SELECT failures FROM login_attempts WHERE key LIKE 'email:%'",
    );
    expect(rows.rows).toEqual([{ failures: 10 }]);
  });
  it("answers twenty simultaneous sign-ins from one address without a server error", async () => {
    const passwordHash = await hashPassword(password);
    const registered = Array.from(
      { length: 10 },
      (_, i) => `concurrent-${i}@example.com`,
    );
    await client.user.createMany({
      data: registered.map((address) => ({
        email: address,
        passwordHash,
        role: "SELLER" as const,
      })),
      skipDuplicates: true,
    });
    const login = build();
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        i < 10
          ? login(registered[i], i % 2 === 0 ? password : "wrong")
          : login(`concurrent-unknown-${i}@example.com`),
      ),
    );
    expect(
      responses
        .map((response) => response.status)
        .filter((status) => ![200, 401, 429].includes(status)),
    ).toEqual([]);
  });
  it("clears the email count after success", async () => {
    const login = build();
    await login();
    await login();
    await login(email, password).expect(200);
    const table = await database.query(
      "SELECT to_regclass('login_attempts') AS name",
    );
    expect(table.rows[0].name).toBe("login_attempts");
    expect(
      (
        await database.query(
          "SELECT key FROM login_attempts WHERE key LIKE 'email:%'",
        )
      ).rows,
    ).toHaveLength(0);
  });
  it("starts the address window at the first failure and purges expired windows", async () => {
    let time = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => time);
    try {
      const login = build("1");
      await login(email, password).expect(200);
      time += 60000;
      for (let i = 0; i < 20; i++) await login(i + "@example.com").expect(401);
      time += 840000;
      const blocked = await login("0@example.com").expect(429);
      expect(blocked.headers["retry-after"]).toBe("60");
      time += 60000;
      await login("0@example.com").expect(401);
      const rows = await database.query(
        "SELECT failures FROM login_attempts ORDER BY key",
      );
      expect(rows.rows).toEqual([{ failures: 1 }, { failures: 1 }]);
    } finally {
      clock.mockRestore();
    }
  });
  it.each(["0", "1"])(
    "uses the configured proxy hop count %s",
    async (hops) => {
      const login = build(hops);
      for (let i = 1; i <= 20; i++)
        await login(i + "@example.com", "wrong", "203.0.113." + i).expect(401);
      await login(email, "wrong", "203.0.113.21").expect(
        hops === "0" ? 429 : 401,
      );
    },
  );
  it("logs the throttling category without personal data", async () => {
    let output = "";
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });
    const logger = logging.createLogger({ LOG_LEVEL: "warn" }, stream);
    const spy = vi.spyOn(logging, "createLogger").mockReturnValue(logger);
    try {
      const login = build("1", "warn");
      for (let i = 0; i < 5; i++) await login().expect(401);
      await login(email, password).expect(429);
      expect(output).toContain("Sign-in throttled");
      expect(output).toContain('"throttle":"email"');
      for (const sensitive of [
        email,
        password,
        "203.0.113.7",
        createHash("sha256").update(email).digest("hex"),
      ])
        expect(output).not.toContain(sensitive);
    } finally {
      spy.mockRestore();
    }
  });
});
