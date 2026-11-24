import { createHash, randomBytes } from "node:crypto";

import { verifyPassword } from "../../shared/security/password.js";
import type { AuthRepository } from "./auth.repository.js";
import type { LoginRequest } from "./auth.schemas.js";

const dummyPasswordHash = `scrypt-v1$${"0".repeat(32)}$${"0".repeat(128)}`;
const millisecondsPerHour = 60 * 60 * 1000;

function digestToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createAuthService(
  repository: AuthRepository,
  sessionTtlHours: number,
  now: () => number,
) {
  const sessionTtlMs = sessionTtlHours * millisecondsPerHour;
  return {
    async login({ email, password }: LoginRequest) {
      const user = await repository.findUserByEmail(email.toLowerCase());
      const validPassword = await verifyPassword(
        password,
        user?.passwordHash ?? dummyPasswordHash,
      );
      if (!user || !validPassword) return null;

      const token = randomBytes(32).toString("base64url");
      await repository.createSession({
        userId: user.id,
        tokenDigest: digestToken(token),
        expiresAt: new Date(now() + sessionTtlMs),
      });

      return {
        token,
        user: { id: user.id, email: user.email, role: user.role },
      };
    },
    currentUser(token: string) {
      const at = now();
      return repository.renewSession(
        digestToken(token),
        new Date(at),
        new Date(at + sessionTtlMs),
      );
    },
    logout(token: string) {
      return repository.revokeSession(digestToken(token), new Date(now()));
    },
  };
}
