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
    const email = user.email.toLowerCase();
    const existing = await database.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) continue;

    missingUsers.push({
      ...user,
      email,
      passwordHash: await hashPassword(password),
    });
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
