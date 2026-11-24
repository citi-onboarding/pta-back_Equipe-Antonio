import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

import { Pool } from "pg";
import request from "supertest";
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApp } from "../../app/create-app.js";
import { parseEnvironment } from "../../shared/config/env.js";
import { createDatabase } from "../../shared/database/create-database.js";
import { hashPassword } from "../../shared/security/password.js";

describe("authentication migration", () => {
  let container: StartedTestContainer | undefined;
  let database: Pool;
  let databaseUrl: string;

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
  });

  afterAll(async () => {
    try {
      await database?.end();
    } finally {
      await container?.stop();
    }
  });

  it("defines the four supported roles on users", async () => {
    const { rows } = await database.query<{ role: string }>(`
      SELECT enum.enumlabel AS role
      FROM information_schema.columns AS column_info
      JOIN pg_namespace AS namespace ON namespace.nspname = column_info.udt_schema
      JOIN pg_type AS role_type
        ON role_type.typnamespace = namespace.oid AND role_type.typname = column_info.udt_name
      JOIN pg_enum AS enum ON enum.enumtypid = role_type.oid
      WHERE column_info.table_schema = 'public'
        AND column_info.table_name = 'users'
        AND column_info.column_name = 'role'
      ORDER BY enum.enumlabel
    `);

    expect(rows.map(({ role }) => role)).toEqual([
      "ADMIN",
      "FINANCE",
      "MANAGER",
      "SELLER",
    ]);
  });

  it("enforces unique email addresses for users", async () => {
    const { rows } = await database.query<{ indexdef: string }>(`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'users'
    `);

    expect(rows.map(({ indexdef }) => indexdef)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^CREATE UNIQUE INDEX .* USING btree \((?:lower\(\()?email\b/,
        ),
      ]),
    );
  });

  it("requires sessions to reference an existing user", async () => {
    const { rows } = await database.query<{ definition: string }>(`
      SELECT pg_get_constraintdef(constraint_info.oid) AS definition
      FROM pg_constraint AS constraint_info
      WHERE constraint_info.conrelid = to_regclass('public.sessions')
        AND constraint_info.confrelid = to_regclass('public.users')
        AND constraint_info.contype = 'f'
    `);

    expect(rows).toContainEqual({
      definition: expect.stringMatching(
        /^FOREIGN KEY \(user_id\) REFERENCES (?:public\.)?users\(id\)/,
      ),
    });
  });

  describe("login against the migrated database", () => {
    const email = "seller@example.com";
    const password = "integration test password";
    let client: ReturnType<typeof createDatabase>;
    let app: ReturnType<typeof createApp>;
    let userId: string;

    beforeAll(async () => {
      client = createDatabase(databaseUrl);
      const user = await client.user.create({
        data: {
          email,
          passwordHash: await hashPassword(password),
          role: "SELLER",
        },
      });
      userId = user.id;
      app = createApp({
        database: client,
        environment: parseEnvironment({
          NODE_ENV: "test",
          DATABASE_URL: databaseUrl,
          LOG_LEVEL: "silent",
        }),
      });
    });

    afterAll(async () => {
      await client?.$disconnect();
    });

    it("returns a bearer token and stores only its digest for valid credentials", async () => {
      const response = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: email.toUpperCase(), password })
        .expect(200);

      expect(response.body).toEqual({
        token: expect.stringMatching(/\S/),
        user: { id: userId, email, role: "SELLER" },
      });
      const [session] = await client.session.findMany({ where: { userId } });
      expect(session?.tokenDigest).toBe(
        createHash("sha256").update(String(response.body.token)).digest("hex"),
      );
    });

    it("returns the same authentication failure without creating sessions", async () => {
      const count = await client.session.count();
      const wrongPassword = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password: "incorrect password" });
      const unknownEmail = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: "unknown@example.com", password });

      for (const response of [wrongPassword, unknownEmail]) {
        expect(response.status).toBe(401);
        expect(response.headers["content-type"]).toMatch(
          /application\/problem\+json/,
        );
        expect(response.body).toMatchObject({
          status: 401,
          detail: "E-mail ou senha incorretos",
          type: expect.any(String),
          title: expect.any(String),
        });
      }
      expect({ ...wrongPassword.body, requestId: null }).toEqual({
        ...unknownEmail.body,
        requestId: null,
      });
      expect(await client.session.count()).toBe(count);
    });
  });
});
