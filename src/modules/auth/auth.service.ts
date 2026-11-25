import { createHash, randomBytes } from "node:crypto";

import { verifyPassword } from "../../shared/security/password.js";
import type { AuthRepository } from "./auth.repository.js";
import type { LoginRequest } from "./auth.schemas.js";

const dummyPasswordHash = `scrypt-v1$${"0".repeat(32)}$${"0".repeat(128)}`;
const millisecondsPerHour = 60 * 60 * 1000;

const emailAttemptLimit = 5;
const addressAttemptLimit = 20;
const attemptWindowMs = 15 * 60_000;

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function createAuthService(
  repository: AuthRepository,
  sessionTtlHours: number,
  now: () => number,
) {
  const sessionTtlMs = sessionTtlHours * millisecondsPerHour;
  return {
    login(
      { email, password }: LoginRequest,
      { clientAddress }: { clientAddress: string },
    ) {
      return repository.withLoginTransaction(async (store) => {
        const at = now();
        const normalizedEmail = email.toLowerCase();
        const emailKey = "email:" + digest(normalizedEmail);
        const addressKey = "address:" + digest(clientAddress);
        const attempts = await store.registerAttempts(
          [emailKey, addressKey],
          new Date(at),
          new Date(at - attemptWindowMs),
        );
        let blocked:
          | {
              outcome: "throttled";
              limit: "email" | "address";
              retryAfterSeconds: number;
            }
          | undefined;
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
        if (blocked) return blocked;
        const user = await store.findUserByEmail(normalizedEmail);
        const validPassword = await verifyPassword(
          password,
          user?.passwordHash ?? dummyPasswordHash,
        );
        if (!user || !validPassword)
          return { outcome: "invalid-credentials" } as const;

        const token = randomBytes(32).toString("base64url");
        await store.clearAttempts(emailKey);
        await store.forgiveAttempt(addressKey);
        await store.createSession({
          userId: user.id,
          tokenDigest: digest(token),
          expiresAt: new Date(at + sessionTtlMs),
        });

        return {
          outcome: "signed-in" as const,
          token,
          user: { id: user.id, email: user.email, role: user.role },
        };
      });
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
