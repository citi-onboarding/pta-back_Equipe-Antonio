import { createHash, randomBytes } from "node:crypto";

import type { createDatabase } from "../../src/shared/database/create-database.js";
import type { Role } from "../../src/shared/database/generated/enums.js";

/**
 * Creates a user with a live session straight in the database, for tests that
 * need a signed-in caller and are not about signing in. The user cannot sign
 * in with a password.
 */
export async function createTestSession(
  database: ReturnType<typeof createDatabase>,
  { email, role }: { email: string; role: Role },
) {
  const user = await database.user.create({
    data: { email, role, passwordHash: "not-used-by-these-tests" },
  });
  const token = randomBytes(32).toString("base64url");
  await database.session.create({
    data: {
      userId: user.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      tokenDigest: createHash("sha256").update(token).digest("hex"),
    },
  });
  return { userId: user.id, token };
}
