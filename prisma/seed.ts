import { z } from "zod";

import { createDatabase } from "../src/shared/database/create-database.js";
import { hashPassword } from "../src/shared/security/password.js";
import { todayInRecife } from "../src/shared/time/business-date.js";

import { buildSeedContracts } from "./seed-contracts.js";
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

  // Demo contracts need their customer (loaded by the ERP sync). A contract
  // whose customer is missing is skipped with a warning; the seed still succeeds.
  const demoContracts = buildSeedContracts(todayInRecife(new Date()));
  const knownCustomers = await database.customer.findMany({
    where: { erpCode: { in: demoContracts.map((c) => c.customerCode) } },
    select: { erpCode: true },
  });
  const knownCodes = new Set(knownCustomers.map((c) => c.erpCode));
  const contractsToCreate = [];
  for (const contract of demoContracts) {
    if (!knownCodes.has(contract.customerCode)) {
      console.warn(
        `Skipping contract ${contract.number}: customer ${contract.customerCode} is not in the database (run the ERP sync first).`,
      );
      continue;
    }
    contractsToCreate.push({
      ...contract,
      startsOn: new Date(`${contract.startsOn}T00:00:00Z`),
      endsOn: new Date(`${contract.endsOn}T00:00:00Z`),
    });
  }
  if (contractsToCreate.length > 0) {
    await database.contract.createMany({
      data: contractsToCreate,
      skipDuplicates: true,
    });
  }
} finally {
  await database.$disconnect();
}
