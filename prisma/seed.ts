import { createDatabase } from "../src/shared/database/create-database.js";
import { hashPassword } from "../src/shared/security/password.js";

import { seedUsers } from "./seed-users.js";

const password = process.env.SEED_DEFAULT_PASSWORD;
if (!password?.trim()) {
  throw new Error("Set SEED_DEFAULT_PASSWORD before running the seed.");
}

const database = createDatabase();

try {
  const missingUsers = [];
  for (const user of seedUsers) {
    const existing = await database.user.findFirst({
      where: { email: { equals: user.email, mode: "insensitive" } },
      select: { id: true },
    });
    if (existing) continue;

    missingUsers.push({ ...user, passwordHash: await hashPassword(password) });
  }

  if (missingUsers.length > 0) {
    await database.user.createMany({
      data: missingUsers,
      skipDuplicates: true,
    });
  }
} finally {
  await database.$disconnect();
}
