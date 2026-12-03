import { createHash } from "node:crypto";
import type { LoginRepository } from "./auth.repository.js";
import { beforeAll, expect, it, vi } from "vitest";
import {
  hashPassword,
  verifyPassword,
} from "../../shared/security/password.js";
import { createAuthService } from "./auth.service.js";
vi.mock("../../shared/security/password.js", { spy: true });
const actualPassword = await vi.importActual<
  typeof import("../../shared/security/password.js")
>("../../shared/security/password.js");
const email = "seller@example.com",
  password = "correct password",
  address = "203.0.113.7";
let passwordHash: string;
beforeAll(async () => {
  passwordHash = await hashPassword(password);
});
function setup() {
  let time = Date.UTC(2026, 0, 1);
  const attempts = new Map<
    string,
    { key: string; failures: number; windowStartedAt: Date }
  >();
  const sessionWrites: boolean[] = [];
  const user = { id: "seller", role: "SELLER" as const, email, passwordHash };
  const transaction = { active: false };
  const repository = {
    findUserByEmail: (value: string) =>
      Promise.resolve(value === email ? user : null),
    createSession: vi.fn((_session: unknown) => {
      sessionWrites.push(transaction.active);
      return Promise.resolve();
    }),
    renewSession: vi.fn(),
    revokeSession: vi.fn(),
    registerAttempts: vi.fn((keys: string[], at: Date, cutoff: Date) => {
      for (const [key, row] of attempts)
        if (row.windowStartedAt <= cutoff) attempts.delete(key);
      const rows = keys.map((key) => {
        const row = attempts.get(key) ?? {
          key,
          failures: 0,
          windowStartedAt: at,
        };
        row.failures++;
        attempts.set(key, row);
        return { ...row };
      });
      return Promise.resolve(rows);
    }),
    clearAttempts: (key: string) => {
      attempts.delete(key);
      return Promise.resolve();
    },
    forgiveAttempt: (key: string) => {
      const row = attempts.get(key);
      if (row && --row.failures === 0) attempts.delete(key);
      return Promise.resolve();
    },
  };
  const service = createAuthService(
    {
      ...repository,
      withLoginTransaction: async <T>(
        run: (store: LoginRepository) => Promise<T>,
      ) => {
        transaction.active = true;
        try {
          return await run(repository);
        } finally {
          transaction.active = false;
        }
      },
    },
    2,
    () => time,
  );
  const login = (
    identifier = email,
    secret = "wrong",
    clientAddress = address,
  ) =>
    service.login({ email: identifier, password: secret }, { clientAddress });
  async function fail(count: number, identifier = email) {
    for (let i = 0; i < count; i++) await login(identifier);
  }
  return {
    service,
    login,
    fail,
    repository,
    attempts,
    transaction,
    sessionWrites,
    advance: (ms: number) => {
      time += ms;
    },
    now: () => time,
  };
}
it("blocks the sixth attempt before password verification or session creation", async () => {
  const { login, fail, repository } = setup();
  await fail(5);
  vi.mocked(verifyPassword).mockClear();
  expect(await login(email, password)).toMatchObject({
    outcome: "throttled",
    limit: "email",
  });
  expect(verifyPassword).not.toHaveBeenCalled();
  expect(repository.createSession).not.toHaveBeenCalled();
});
it(
  "verifies the password outside any repository transaction",
  { timeout: 30_000 },
  async () => {
    const { login, transaction, sessionWrites } = setup();
    const verifications: boolean[] = [];
    vi.mocked(verifyPassword).mockImplementation((secret, hash) => {
      verifications.push(transaction.active);
      return actualPassword.verifyPassword(secret, hash);
    });
    try {
      expect(await login(email, password)).toMatchObject({
        outcome: "signed-in",
      });
      expect(await login(email, "wrong")).toMatchObject({
        outcome: "invalid-credentials",
      });
      expect(await login("unknown@example.com")).toMatchObject({
        outcome: "invalid-credentials",
      });
    } finally {
      vi.mocked(verifyPassword).mockRestore();
    }
    expect(verifications).toEqual([false, false, false]);
    expect(sessionWrites).toEqual([true]);
  },
);
it(
  "throttles unknown emails identically and normalizes case",
  { timeout: 30_000 },
  async () => {
    const { login, fail } = setup();
    await fail(5, email.toUpperCase());
    await fail(5, "unknown@example.com");
    const blocked = await login();
    expect(blocked).toMatchObject({ outcome: "throttled" });
    expect(await login("unknown@example.com")).toEqual(blocked);
  },
);
it(
  "clears the email count and creates a session with the configured deadline",
  { timeout: 30_000 },
  async () => {
    const { login, fail, repository, attempts, now } = setup();
    await fail(4);
    expect(await login(email, password)).toMatchObject({
      outcome: "signed-in",
      token: expect.any(String),
      user: { email },
    });
    expect(repository.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: new Date(now() + 7200000) }),
    );
    expect([...attempts.keys()].some((key) => key.startsWith("email:"))).toBe(
      false,
    );
    for (let i = 0; i < 4; i++) {
      expect(await login()).toMatchObject({ outcome: "invalid-credentials" });
    }
  },
);
it("limits each address independently", { timeout: 30_000 }, async () => {
  const { login } = setup();
  for (let i = 0; i < 20; i++) await login(i + "@example.com");
  expect(await login()).toMatchObject({
    outcome: "throttled",
    limit: "address",
  });
  expect(await login(email, "wrong", "203.0.113.8")).toMatchObject({
    outcome: "invalid-credentials",
  });
});
it("rounds the remaining window up and expires it at fifteen minutes", async () => {
  const { login, fail, advance } = setup();
  await fail(5);
  advance(899001);
  expect(await login()).toMatchObject({
    outcome: "throttled",
    retryAfterSeconds: 1,
  });
  advance(999);
  expect(await login()).toMatchObject({ outcome: "invalid-credentials" });
  // Seven logins with real password hashing: under coverage on a loaded
  // machine they pass the default limit of 5 seconds.
}, 15_000);
it("sends only prefixed digests to the counter repository", async () => {
  const { login, repository } = setup();
  await login();
  expect(repository.registerAttempts).toHaveBeenCalledWith(
    [
      expect.stringMatching(/^email:[a-f0-9]{64}$/),
      expect.stringMatching(/^address:[a-f0-9]{64}$/),
    ],
    expect.any(Date),
    expect.any(Date),
  );
});

it("uses the injected lifetime when creating a session", async () => {
  const { login, repository, now } = setup();
  await login(email, password);
  expect(repository.createSession).toHaveBeenCalledWith(
    expect.objectContaining({
      expiresAt: new Date(now() + 2 * 60 * 60 * 1000),
    }),
  );
});

it("renews the live session by digest using the configured idle window", async () => {
  const { service, repository, now } = setup();
  const token = "a".repeat(43);
  const user = { id: "seller", email, role: "SELLER" };
  repository.renewSession.mockResolvedValue(user);
  expect(await service.authenticate(token)).toEqual(user);
  expect(repository.renewSession).toHaveBeenCalledWith(
    createHash("sha256").update(token).digest("hex"),
    new Date(now()),
    new Date(now() + 2 * 60 * 60 * 1000),
  );
});
it("reports an unsuccessful revocation of an expired session", async () => {
  const { service, repository, now } = setup();
  const token = "b".repeat(43);
  repository.revokeSession.mockResolvedValue(false);
  expect(await service.logout(token)).toBe(false);
  expect(repository.revokeSession).toHaveBeenCalledWith(
    createHash("sha256").update(token).digest("hex"),
    new Date(now()),
  );
});
