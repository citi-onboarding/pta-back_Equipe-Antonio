import { existsSync } from "node:fs";
import { createAuthService } from "./auth.service.js";
import { createAuthRepository } from "./auth.repository.js";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

import express from "express";
import { Pool } from "pg";
import request from "supertest";
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createApp } from "../../app/create-app.js";
import { parseEnvironment } from "../../shared/config/env.js";
import { createDatabase } from "../../shared/database/create-database.js";
import { problemHandler } from "../../shared/http/problem.js";
import { requireRole } from "../../shared/http/require-role.js";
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

  describe("authentication against the migrated database", () => {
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

    async function createSession(expiresAt: Date) {
      const token = randomBytes(32).toString("base64url");
      const session = await client.session.create({
        data: {
          userId,
          expiresAt,
          tokenDigest: createHash("sha256").update(token).digest("hex"),
        },
      });
      return { token, id: session.id };
    }

    it("returns a bearer token and stores only its digest for valid credentials", async () => {
      const response = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: email.toUpperCase(), password })
        .expect(200);

      expect(response.body).toEqual({
        token: expect.stringMatching(/\S/),
        user: { id: userId, email, role: "SELLER" },
      });
      const tokenDigest = createHash("sha256")
        .update(String(response.body.token))
        .digest("hex");
      const session = await client.session.findUnique({
        where: { tokenDigest },
      });
      expect(session?.userId).toBe(userId);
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

    it("returns the current user and refreshes the idle deadline", async () => {
      const session = await createSession(new Date(Date.now() + 60_000));
      const twoHours = 2 * 60 * 60 * 1000;
      const earliestExpiry = Date.now() + twoHours;

      await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${session.token}`)
        .expect(200, { id: userId, email, role: "SELLER" });

      const latestExpiry = Date.now() + twoHours;
      const refreshed = await client.session.findUniqueOrThrow({
        where: { id: session.id },
      });
      expect(refreshed.expiresAt.getTime()).toBeGreaterThanOrEqual(
        earliestExpiry,
      );
      expect(refreshed.expiresAt.getTime()).toBeLessThanOrEqual(latestExpiry);
    });

    it("rejects an expired session without refreshing it", async () => {
      const expiresAt = new Date(Date.now() - 60_000);
      const session = await createSession(expiresAt);

      await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${session.token}`)
        .expect(401)
        .expect("Content-Type", /application\/problem\+json/);

      const stored = await client.session.findUniqueOrThrow({
        where: { id: session.id },
      });
      expect(stored.expiresAt).toEqual(expiresAt);
    });

    it("accepts a renewed session after its original deadline", async () => {
      const originalDeadline = Date.now() + 60_000;
      const session = await createSession(new Date(originalDeadline));
      let time = originalDeadline - 1;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => time);
      try {
        const controlledApp = createApp({
          database: client,
          environment: parseEnvironment({
            NODE_ENV: "test",
            DATABASE_URL: databaseUrl,
            LOG_LEVEL: "silent",
          }),
        });
        const getCurrentUser = () =>
          request(controlledApp)
            .get("/api/v1/auth/me")
            .set("Authorization", `Bearer ${session.token}`);

        await getCurrentUser().expect(200);
        time = originalDeadline + 1;
        await getCurrentUser().expect(200, {
          id: userId,
          email,
          role: "SELLER",
        });
      } finally {
        clock.mockRestore();
      }
    });

    it("rejects a session exactly at its idle deadline", async () => {
      const deadline = Date.now() + 60_000;
      const session = await createSession(new Date(deadline));
      const clock = vi.spyOn(Date, "now").mockReturnValue(deadline);
      try {
        const controlledApp = createApp({
          database: client,
          environment: parseEnvironment({
            NODE_ENV: "test",
            DATABASE_URL: databaseUrl,
            LOG_LEVEL: "silent",
          }),
        });
        await request(controlledApp)
          .get("/api/v1/auth/me")
          .set("Authorization", `Bearer ${session.token}`)
          .expect(401);

        const stored = await client.session.findUniqueOrThrow({
          where: { id: session.id },
        });
        expect(stored.expiresAt.getTime()).toBe(deadline);
      } finally {
        clock.mockRestore();
      }
    });

    it.each([
      ["missing", {}],
      ["malformed", { Authorization: "Bearer invalid token" }],
      [
        "unknown",
        { Authorization: `Bearer ${randomBytes(32).toString("base64url")}` },
      ],
    ] as const)("rejects a %s bearer token", async (_label, headers) => {
      await request(app)
        .get("/api/v1/auth/me")
        .set({ ...headers })
        .expect(401)
        .expect("Content-Type", /application\/problem\+json/);
    });

    it("revokes only the session used to sign out", async () => {
      const expiresAt = new Date(Date.now() + 60_000);
      const current = await createSession(expiresAt);
      const other = await createSession(expiresAt);

      await request(app)
        .post("/api/v1/auth/logout")
        .set("Authorization", `Bearer ${current.token}`)
        .expect(204, "");
      await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${current.token}`)
        .expect(401);
      await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${other.token}`)
        .expect(200, { id: userId, email, role: "SELLER" });
    });

    it("keeps logout effective when a session renewal runs concurrently", async () => {
      const session = await createSession(new Date(Date.now() + 60_000));
      const authorization = `Bearer ${session.token}`;
      const [lookup] = await Promise.all([
        request(app).get("/api/v1/auth/me").set("Authorization", authorization),
        request(app)
          .post("/api/v1/auth/logout")
          .set("Authorization", authorization)
          .expect(204),
      ]);

      expect([200, 401]).toContain(lookup.status);
      expect(
        await client.session.findUnique({ where: { id: session.id } }),
      ).toBeNull();
      await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", authorization)
        .expect(401);
    });

    it("returns 404 for an authenticated unknown path", async () => {
      const session = await createSession(new Date(Date.now() + 60000));
      await request(app)
        .get("/api/v1/unknown")
        .set("Authorization", "Bearer " + session.token)
        .expect(404);
    });
    it("rejects sign-out at an expired deadline", async () => {
      const session = await createSession(new Date(Date.now() - 1));
      await request(app)
        .post("/api/v1/auth/logout")
        .set("Authorization", "Bearer " + session.token)
        .expect(401);
    });
    it("rejects the session of a deleted user", async () => {
      const account = await client.user.create({
        data: {
          email: "deleted@example.com",
          passwordHash: await hashPassword(password),
          role: "SELLER",
        },
      });
      const login = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: account.email, password })
        .expect(200);
      await client.user.delete({ where: { id: account.id } });
      await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", "Bearer " + login.body.token)
        .expect(401);
    });

    it("enforces the current role on a manager-only operation", async () => {
      const path = "./auth.middleware.js";
      const middleware = existsSync(
        new URL("./auth.middleware.ts", import.meta.url),
      )
        ? await import(path)
        : undefined;
      expect(middleware?.createAuthenticate).toBeTypeOf("function");
      let time = Date.now();
      const protectedApp = express();

      let executions = 0;
      protectedApp.get(
        "/manager-only",
        middleware.createAuthenticate(
          createAuthService(createAuthRepository(client), 2, () => time),
        ),
        requireRole("MANAGER"),
        (_incoming, response) => {
          executions++;
          response.status(204).end();
        },
      );
      protectedApp.use(problemHandler);

      const session = await createSession(new Date(time + 60_000));
      const managerRequest = () =>
        request(protectedApp)
          .get("/manager-only")
          .set("Authorization", `Bearer ${session.token}`);

      await managerRequest()
        .expect(403)
        .expect("Content-Type", /application\/problem\+json/);
      expect(executions).toBe(0);
      const stored = () =>
        client.session.findUniqueOrThrow({ where: { id: session.id } });
      expect((await stored()).expiresAt).toEqual(new Date(time + 7200000));
      time += 60001;

      await client.user.update({
        where: { id: userId },
        data: { role: "MANAGER" },
      });
      try {
        await managerRequest().expect(204);
        expect(executions).toBe(1);
        await client.user.update({
          where: { id: userId },
          data: { role: "SELLER" },
        });
        await managerRequest().expect(403);
        const deadline = (await stored()).expiresAt;
        time = deadline.getTime();
        await managerRequest().expect(401);
        expect(executions).toBe(1);
        expect((await stored()).expiresAt).toEqual(deadline);
      } finally {
        await client.user.update({
          where: { id: userId },
          data: { role: "SELLER" },
        });
      }
    });
  });
});
