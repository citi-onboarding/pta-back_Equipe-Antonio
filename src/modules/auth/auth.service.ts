import { createHash, randomBytes } from "node:crypto";

import { verifyPassword } from "../../shared/security/password.js";
import type { AuthRepository } from "./auth.repository.js";
import type { LoginRequest } from "./auth.schemas.js";

const dummyPasswordHash = `scrypt-v1$${"0".repeat(32)}$${"0".repeat(128)}`;
const millisecondsPerHour = 60 * 60 * 1000;

export function createAuthService(
  repository: AuthRepository,
  sessionTtlHours: number,
  now: () => number,
) {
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
        tokenDigest: createHash("sha256").update(token).digest("hex"),
        expiresAt: new Date(now() + sessionTtlHours * millisecondsPerHour),
      });

      return {
        token,
        user: { id: user.id, email: user.email, role: user.role },
      };
    },
  };
}
