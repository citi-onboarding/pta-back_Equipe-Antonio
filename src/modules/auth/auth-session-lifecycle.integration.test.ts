import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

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

import { captureLog } from "../../../tests/support/captured-log.js";
import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import { createTestSession } from "../../../tests/support/test-sessions.js";
import { createApp } from "../../app/create-app.js";
import { parseEnvironment } from "../../shared/config/env.js";
import { createDatabase } from "../../shared/database/create-database.js";
import { hashPassword } from "../../shared/security/password.js";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const email = "lifecycle-seller@example.com";
const password = "correct-horse-battery-staple-7f3a";
const wrongPassword = "wrong-horse-battery-staple-91c4";
const throttledDetail = "Muitas tentativas. Tente novamente em alguns minutos.";
const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;

describe("session lifecycle", () => {
  let postgres: TestPostgres | undefined;
  let databaseUrl: string;
  let database: ReturnType<typeof createDatabase>;

  beforeAll(async () => {
    postgres = await startMigratedPostgres();
    databaseUrl = postgres.url;
    database = createDatabase(databaseUrl);
    await database.user.create({
      data: {
        email,
        passwordHash: await hashPassword(password),
        role: "SELLER",
      },
    });
  }, 120_000);

  afterAll(async () => {
    await database?.$disconnect();
    await postgres?.stop();
  });

  beforeEach(async () => {
    await database.session.deleteMany();
    await database.loginAttempt.deleteMany();
  });

  /** The service keeps `Date.now` itself, so spy on it before calling this. */
  function build(logger?: ReturnType<typeof captureLog>["logger"]) {
    const app = createApp({
      database,
      environment: parseEnvironment({
        NODE_ENV: "test",
        DATABASE_URL: databaseUrl,
        LOG_LEVEL: "silent",
        SESSION_MAX_HOURS: "12",
      }),
      ...(logger ? { logger } : {}),
    });
    const get = (path: string, token: string) =>
      request(app).get(path).set("Authorization", `Bearer ${token}`);
    return {
      get,
      signIn: (identifier = email, secret = password) =>
        request(app)
          .post("/api/v1/auth/login")
          .send({ email: identifier, password: secret }),
      me: (token: string) => get("/api/v1/auth/me", token),
      signOut: (token: string) =>
        request(app)
          .post("/api/v1/auth/logout")
          .set("Authorization", `Bearer ${token}`),
    };
  }

  /** Time starts at the real present and only moves when the test says so. */
  async function withClock(
    run: (advance: (milliseconds: number) => void) => Promise<void>,
  ) {
    let time = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => time);
    try {
      await run((milliseconds) => {
        time += milliseconds;
      });
    } finally {
      clock.mockRestore();
    }
  }

  it("blocks the right password after twenty failures from one address, until the window ends", async () => {
    await withClock(async (advance) => {
      const { signIn } = build();
      for (let i = 0; i < 20; i++)
        await signIn(`unknown-${i}@example.com`, wrongPassword).expect(401);

      const blocked = await signIn().expect(429);
      expect(blocked.headers["retry-after"]).toBe("900");
      expect(blocked.body.detail).toBe(throttledDetail);
      expect(await database.session.count()).toBe(0);

      advance(15 * minute);
      await signIn().expect(200);
    });
  });

  it("keeps an email blocked until the last second of its window", async () => {
    await withClock(async (advance) => {
      const { signIn, me } = build();
      for (let i = 0; i < 5; i++)
        await signIn(email, wrongPassword).expect(401);

      const first = await signIn().expect(429);
      expect(first.headers["retry-after"]).toBe("900");

      advance(15 * minute - second);
      const last = await signIn().expect(429);
      expect(last.headers["retry-after"]).toBe("1");

      advance(second);
      const accepted = await signIn().expect(200);
      await me(accepted.body.token).expect(200);
    });
  });

  it("keeps a session in hourly use alive and ends it after two idle hours", async () => {
    await withClock(async (advance) => {
      const { signIn, me } = build();
      const { body } = await signIn().expect(200);

      for (let i = 0; i < 11; i++) {
        advance(hour);
        await me(body.token).expect(200);
      }

      advance(2 * hour);
      await me(body.token).expect(401);
    });
  });

  it("keeps both attempt counters when creating the session fails", async () => {
    const { signIn } = build();
    for (let i = 0; i < 2; i++) await signIn(email, wrongPassword).expect(401);
    await database.$executeRawUnsafe(
      `CREATE FUNCTION reject_session() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'session rejected by the test'; END $$`,
    );
    try {
      await database.$executeRawUnsafe(
        `CREATE TRIGGER reject_session BEFORE INSERT ON sessions FOR EACH ROW EXECUTE FUNCTION reject_session()`,
      );

      await signIn().expect(500);

      expect(await database.session.count()).toBe(0);
      const counters = await database.loginAttempt.findMany({
        orderBy: { key: "asc" },
      });
      expect(counters).toEqual([
        expect.objectContaining({
          key: expect.stringMatching(/^address:/),
          failures: 3,
        }),
        expect.objectContaining({
          key: expect.stringMatching(/^email:/),
          failures: 3,
        }),
      ]);
    } finally {
      await database.$executeRawUnsafe(
        `DROP FUNCTION reject_session() CASCADE`,
      );
    }
  });

  it("logs the requests of a whole session without token, password or email", async () => {
    const log = captureLog();
    const { signIn, me, signOut } = build(log.logger);

    const { body } = await signIn().expect(200);
    await signIn(email, wrongPassword).expect(401);
    await me(body.token).expect(200);
    await signOut(body.token).expect(204);
    await me(body.token).expect(401);

    const requestLines = log
      .output()
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => "responseTime" in entry);
    expect(requestLines).toHaveLength(5);
    for (const sensitive of [
      body.token as string,
      createHash("sha256").update(body.token).digest("hex"),
      password,
      wrongPassword,
      email,
    ])
      expect(log.output()).not.toContain(sensitive);
  });

  /**
   * Signs in and calls the API every hour for twelve hours, then waits one more
   * minute. The hourly answers are not asserted, so the tests that use this fail
   * only for the missing maximum lifetime.
   */
  async function useSessionPastTwelveHours(
    api: ReturnType<typeof build>,
    advance: (milliseconds: number) => void,
  ) {
    const { body } = await api.signIn().expect(200);
    for (let i = 0; i < 12; i++) {
      advance(hour);
      await api.me(body.token);
    }
    advance(minute);
    return body.token as string;
  }

  it.fails(
    "S3-34-A1 rejects a session in use 12 hours after sign-in",
    async () => {
      await withClock(async (advance) => {
        const api = build();
        const token = await useSessionPastTwelveHours(api, advance);

        await api.me(token).expect(401);
      });
    },
  );

  it.fails(
    "S3-34-A1 refuses sign-out of a session older than 12 hours",
    async () => {
      await withClock(async (advance) => {
        const api = build();
        const token = await useSessionPastTwelveHours(api, advance);

        await api.signOut(token).expect(401);
      });
    },
  );

  it("S3-34-A2 forbids caching the sign-in response", async () => {
    const response = await build().signIn().expect(200);
    expect(response.body).toMatchObject({
      token: expect.any(String),
      user: { email },
    });

    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("S3-34-A2 forbids caching the current user", async () => {
    const { token } = await createTestSession(database, {
      email: "current-user@example.com",
      role: "SELLER",
    });
    const response = await build().me(token).expect(200);
    expect(response.body.email).toBe("current-user@example.com");

    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("S3-34-A2 forbids caching a private business route", async () => {
    const { token } = await createTestSession(database, {
      email: "contracts-manager@example.com",
      role: "MANAGER",
    });
    const response = await build().get("/api/v1/contracts", token).expect(200);

    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("S3-34-A2 forbids caching a refused and a throttled sign-in", async () => {
    const { signIn } = build();
    for (let i = 0; i < 5; i++) {
      const refused = await signIn(email, wrongPassword).expect(401);
      expect(refused.headers["cache-control"]).toBe("no-store");
    }

    const blocked = await signIn().expect(429);

    expect(blocked.headers["retry-after"]).toBeDefined();
    expect(blocked.headers["cache-control"]).toBe("no-store");
  });

  function revokeUserSessions(address: string) {
    return spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/revoke-user-sessions.ts", address],
      {
        cwd: repositoryRoot,
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          // A file that does not exist, so the local .env is never loaded.
          DOTENV_CONFIG_PATH: "tests/revoke-sessions-no-dotenv",
        },
        encoding: "utf8",
      },
    );
  }

  it("S3-34-A3 revokes every session of one user", async () => {
    const other = "other-seller@example.com";
    await database.user.create({
      data: {
        email: other,
        passwordHash: await hashPassword(password),
        role: "SELLER",
      },
    });
    const { signIn, me } = build();
    const firstToken = (await signIn().expect(200)).body.token as string;
    const secondToken = (await signIn().expect(200)).body.token as string;
    const otherToken = (await signIn(other).expect(200)).body.token as string;
    for (const token of [firstToken, secondToken, otherToken])
      await me(token).expect(200);

    const result = revokeUserSessions(email);

    expect(result.status).toBe(0);
    await me(firstToken).expect(401);
    await me(secondToken).expect(401);
    await me(otherToken).expect(200);
    for (const sensitive of [firstToken, secondToken, otherToken, email, other])
      expect(result.stdout + result.stderr).not.toContain(sensitive);
  });

  it("S3-34-A3 matches the email in any case and fails for an unknown one", async () => {
    const { signIn, me } = build();
    const token = (await signIn().expect(200)).body.token as string;

    const unknown = revokeUserSessions("nobody@example.com");
    expect(unknown.status).toBe(1);
    await me(token).expect(200);

    const result = revokeUserSessions(email.toUpperCase());

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Revoked 1 session(s).");
    await me(token).expect(401);
  });
});
