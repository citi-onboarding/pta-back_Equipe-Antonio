import { createHash, randomBytes } from "node:crypto";

import type { Database } from "../../src/shared/database/create-database.js";
import type { Role } from "../../src/shared/database/generated/enums.js";

export interface TestSession {
  userId: string;
  token: string;
}

export interface TestSessionOptions {
  role: Role;
  /** Generated when absent, so each call creates a distinct user. */
  email?: string;
  sellerCode?: string | null;
  /** Milliseconds from now; a negative value makes the session already expired. */
  expiresInMs?: number;
}

let sequence = 0;

/**
 * Creates a user with a live session straight in the database, the way login
 * does: the client keeps a random token and the database stores only its
 * SHA-256 digest. For tests that need a signed-in caller and are not about
 * signing in; the user cannot sign in with a password.
 */
export async function createTestSession(
  database: Database,
  {
    role,
    email,
    sellerCode = null,
    expiresInMs = 3_600_000,
  }: TestSessionOptions,
): Promise<TestSession> {
  sequence += 1;
  const user = await database.user.create({
    data: {
      email:
        email ??
        `test-session-${role.toLowerCase()}-${String(sequence)}-${randomBytes(4).toString("hex")}@example.com`,
      passwordHash: "not-used-by-these-tests",
      role,
      sellerCode,
    },
  });
  const token = randomBytes(32).toString("base64url");
  await database.session.create({
    data: {
      userId: user.id,
      expiresAt: new Date(Date.now() + expiresInMs),
      tokenDigest: createHash("sha256").update(token).digest("hex"),
    },
  });
  return { userId: user.id, token };
}

/** A bearer value no session can match: it is not a token login issues. */
export const malformedBearer = "Bearer not a token!";
