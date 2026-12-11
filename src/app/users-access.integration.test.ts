import { createHash, randomBytes } from "node:crypto";

import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { captureLog } from "../../tests/support/captured-log.js";
import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { createTestSession } from "../../tests/support/test-sessions.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { createApp } from "./create-app.js";

type Role = "ADMIN" | "SELLER" | "MANAGER" | "FINANCE";

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let app: ReturnType<typeof createApp>;
const log = captureLog();
const passwordHash = "stored-password-hash";
const tokens = { ADMIN: "", SELLER: "", MANAGER: "", FINANCE: "", EXPIRED: "" };

const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

function db(): Database {
  if (!database) throw new Error("Database was not started.");
  return database;
}

async function signIn(
  email: string,
  role: Role,
  { expiresAt = new Date(Date.now() + 3_600_000), sellerCode = "" } = {},
) {
  const user = await db().user.create({
    data: { email, passwordHash, role, sellerCode: sellerCode || null },
  });
  const token = randomBytes(32).toString("base64url");
  await db().session.create({
    data: { userId: user.id, tokenDigest: digest(token), expiresAt },
  });
  return { id: user.id, token };
}

const list = (token?: string) => {
  const call = request(app).get("/api/v1/users");
  return token ? call.set("Authorization", `Bearer ${token}`) : call;
};

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  // Created out of e-mail order, with a pair that only code point order places
  // as ana.souza before anab.
  tokens.SELLER = (
    await signIn("juliana@example.test", "SELLER", {
      sellerCode: "Juliana Freitas",
    })
  ).token;
  tokens.FINANCE = (await signIn("sergio@example.test", "FINANCE")).token;
  tokens.MANAGER = (await signIn("anab@example.test", "MANAGER")).token;
  tokens.ADMIN = (await signIn("ana.souza@example.test", "ADMIN")).token;
  tokens.EXPIRED = (
    await signIn("expired@example.test", "ADMIN", {
      expiresAt: new Date(Date.now() - 60_000),
    })
  ).token;
  app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      CORS_ORIGINS: "http://localhost:5173",
      LOG_LEVEL: "info",
    }),
    logger: log.logger,
  });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

describe("mounted user list route", () => {
  it("lists every account to ADMIN in e-mail order", async () => {
    const response = await list(tokens.ADMIN).expect(200);

    const rows = await db().user.findMany({
      select: { id: true, email: true, role: true, sellerCode: true },
    });
    rows.sort((a, b) => (a.email < b.email ? -1 : 1));
    expect(response.body).toEqual({ users: rows });
    expect(
      response.body.users.map((user: { email: string }) => user.email),
    ).toEqual([
      "ana.souza@example.test",
      "anab@example.test",
      "expired@example.test",
      "juliana@example.test",
      "sergio@example.test",
    ]);
    expect(response.body.users[3]).toMatchObject({
      role: "SELLER",
      sellerCode: "Juliana Freitas",
    });
    expect(response.body.users[0].sellerCode).toBeNull();
  });

  it("lists normalized e-mails with accents in stable code-point order", async () => {
    const expected = [
      "edge.1@example.test",
      "edge1@example.test",
      "èdge@example.test",
      "édge@example.test",
    ];
    await expect(
      db().user.create({
        data: { email: "EDGE.1@EXAMPLE.TEST", passwordHash, role: "ADMIN" },
      }),
    ).rejects.toThrow("users_email_normalized_check");

    const accounts = [];
    try {
      for (const email of [...expected].reverse()) {
        accounts.push(await createTestSession(db(), { role: "ADMIN", email }));
      }
      const first = await list(tokens.ADMIN).expect(200);
      const second = await list(tokens.ADMIN).expect(200);
      expect(second.body).toEqual(first.body);
      const ids = new Set(accounts.map(({ userId }) => userId));
      expect(
        first.body.users
          .filter(({ id }: { id: string }) => ids.has(id))
          .map(({ email }: { email: string }) => email),
      ).toEqual(expected);
    } finally {
      const ids = accounts.map(({ userId }) => userId);
      await db().session.deleteMany({ where: { userId: { in: ids } } });
      await db().user.deleteMany({ where: { id: { in: ids } } });
    }
  });

  it("carries no password hash, token digest or extra field", async () => {
    const response = await list(tokens.ADMIN).expect(200);

    expect(response.text).not.toContain(passwordHash);
    expect(response.text).not.toContain(digest(tokens.ADMIN));
    for (const user of response.body.users)
      expect(Object.keys(user).sort()).toEqual([
        "email",
        "id",
        "role",
        "sellerCode",
      ]);
  });

  it.each(["SELLER", "MANAGER", "FINANCE"] as const)(
    "refuses %s",
    async (role) => {
      const response = await list(tokens[role]).expect(403);

      expect(response.type).toBe("application/problem+json");
      expect(response.text).not.toContain("@example.test");
    },
  );

  it.each([
    { name: "no session", token: () => undefined },
    { name: "an unknown token", token: () => "not-a-session" },
    { name: "an expired ADMIN session", token: () => tokens.EXPIRED },
  ])("refuses $name", async ({ token }) => {
    const response = await list(token()).expect(401);

    expect(response.type).toBe("application/problem+json");
    expect(response.text).not.toContain("@example.test");
  });

  it("refuses a live session whose ADMIN role was removed", async () => {
    const demoted = await signIn("demoted@example.test", "ADMIN");
    await list(demoted.token).expect(200);
    await db().user.update({
      where: { id: demoted.id },
      data: { role: "SELLER" },
    });

    await list(demoted.token).expect(403);
  });

  it("writes no listed e-mail to the log", async () => {
    const before = log.output().length;
    const response = await list(tokens.ADMIN).expect(200);
    const written = () => log.output().slice(before);

    expect(response.body.users).not.toHaveLength(0);
    await expect.poll(written).toContain("/api/v1/users");
    for (const user of response.body.users as { email: string }[])
      expect(log.output()).not.toContain(user.email);
  });
});
