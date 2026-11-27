import { z } from "zod";

import { createDatabase } from "../src/shared/database/create-database.js";
import { hashPassword } from "../src/shared/security/password.js";

import { seedUsers } from "./seed-users.js";

const minimumPasswordLength = 16;
// The seeded accounts include ADMIN and are used on the public staging portal.
const seedPasswordSchema = z
  .string()
  .refine((value) => value.trim().length >= minimumPasswordLength);

const parsedPassword = seedPasswordSchema.safeParse(
  process.env.SEED_DEFAULT_PASSWORD ?? "",
);
if (!parsedPassword.success) {
  throw new Error(
    `Set SEED_DEFAULT_PASSWORD to at least ${String(minimumPasswordLength)} non-blank characters before running the seed.`,
  );
}
const password = parsedPassword.data;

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
