import { z } from "zod";

import { hashPassword } from "../src/shared/security/password.js";
import { todayInRecife } from "../src/shared/time/business-date.js";

import { seedDemoContracts } from "./seed-contracts.js";
import { seedUsers } from "./seed-users.js";

if (process.env.NODE_ENV === "production") {
  throw new Error("The test user seed cannot run in production.");
}

const { createDatabase } =
  await import("../src/shared/database/create-database.js");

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

  // The accounts above are kept even when the demo contracts fail below.
  const today = todayInRecife(new Date());
  await database.$transaction(
    (transaction) => seedDemoContracts(transaction, today),
    { timeout: 30_000 },
  );
} finally {
  await database.$disconnect();
}
