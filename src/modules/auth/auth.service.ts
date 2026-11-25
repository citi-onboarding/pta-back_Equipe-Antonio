import { createHash, randomBytes } from "node:crypto";

import { verifyPassword } from "../../shared/security/password.js";
import type { AuthRepository, LoginRepository } from "./auth.repository.js";
import type { LoginRequest } from "./auth.schemas.js";

const dummyPasswordHash = `scrypt-v1$${"0".repeat(32)}$${"0".repeat(128)}`;
const millisecondsPerHour = 60 * 60 * 1000;

const emailAttemptLimit = 5;
const addressAttemptLimit = 20;
const attemptWindowMs = 15 * 60_000;

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

type Attempt = Awaited<ReturnType<LoginRepository["registerAttempts"]>>[number];

interface Throttle {
  outcome: "throttled";
  limit: "email" | "address";
  retryAfterSeconds: number;
}

function findThrottle(
  attempts: Attempt[],
  emailKey: string,
  at: number,
): Throttle | undefined {
  let blocked: Throttle | undefined;
  for (const attempt of attempts) {
    const limit = attempt.key === emailKey ? "email" : "address";
    if (
      attempt.failures <=
      (limit === "email" ? emailAttemptLimit : addressAttemptLimit)
    )
      continue;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil(
        (attempt.windowStartedAt.getTime() + attemptWindowMs - at) / 1000,
      ),
    );
    if (!blocked || retryAfterSeconds > blocked.retryAfterSeconds)
      blocked = { outcome: "throttled", limit, retryAfterSeconds };
  }
  return blocked;
}

export function createAuthService(
  repository: AuthRepository,
  sessionTtlHours: number,
  now: () => number,
) {
  const sessionTtlMs = sessionTtlHours * millisecondsPerHour;
  return {
    async login(
      { email, password }: LoginRequest,
      { clientAddress }: { clientAddress: string },
    ) {
      const at = now();
      const normalizedEmail = email.toLowerCase();
      const emailKey = "email:" + digest(normalizedEmail);
      const addressKey = "address:" + digest(clientAddress);
      const attempts = await repository.withLoginTransaction((store) =>
        store.registerAttempts(
          [emailKey, addressKey],
          new Date(at),
          new Date(at - attemptWindowMs),
        ),
      );
      const blocked = findThrottle(attempts, emailKey, at);
      if (blocked) return blocked;

      const user = await repository.findUserByEmail(normalizedEmail);
      const validPassword = await verifyPassword(
        password,
        user?.passwordHash ?? dummyPasswordHash,
      );
      if (!user || !validPassword)
        return { outcome: "invalid-credentials" } as const;

      const token = randomBytes(32).toString("base64url");
      await repository.withLoginTransaction(async (store) => {
        await store.clearAttempts(emailKey);
        await store.forgiveAttempt(addressKey);
        await store.createSession({
          userId: user.id,
          tokenDigest: digest(token),
          expiresAt: new Date(at + sessionTtlMs),
        });
      });

      return {
        outcome: "signed-in" as const,
        token,
        user: { id: user.id, email: user.email, role: user.role },
      };
    },
    authenticate(token: string) {
      const at = now();
      return repository.renewSession(
        digest(token),
        new Date(at),
        new Date(at + sessionTtlMs),
      );
    },
    logout(token: string) {
      return repository.revokeSession(digest(token), new Date(now()));
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
