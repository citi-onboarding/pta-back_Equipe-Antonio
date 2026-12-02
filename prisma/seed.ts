import { z } from "zod";

import { hashPassword } from "../src/shared/security/password.js";
import { todayInRecife } from "../src/shared/time/business-date.js";

import { buildSeedContracts } from "./seed-contracts.js";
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

  const today = todayInRecife(new Date());
  const demoContracts = buildSeedContracts(today);
  await database.$transaction(async (transaction) => {
    for (const [index, contract] of demoContracts.entries()) {
      const suffix = String(index + 1).padStart(3, "0");
      const customerCode = `DEMO-CUSTOMER-${suffix}`;
      await transaction.customer.upsert({
        where: { erpCode: customerCode },
        update: {},
        create: {
          erpCode: customerCode,
          companyName: `Demo Company ${suffix}`,
          cnpj: `DEMO-${suffix}`,
          city: "Recife",
          state: "PE",
          segment: "Demo",
          creditLimitCents: 0,
          sellerCode: "DEMO",
          registeredOn: new Date(`${today}T00:00:00Z`),
          status: "ATIVO",
          erpUpdatedAt: new Date(`${today}T00:00:00Z`),
        },
      });
      // Repair links created by the previous seed without changing the dates.
      await transaction.contract.updateMany({
        where: { number: contract.number, customerCode: contract.customerCode },
        data: { customerCode },
      });
      await transaction.contract.createMany({
        data: [
          {
            ...contract,
            customerCode,
            startsOn: new Date(`${contract.startsOn}T00:00:00Z`),
            endsOn: new Date(`${contract.endsOn}T00:00:00Z`),
          },
        ],
        skipDuplicates: true,
      });
    }
  });
} finally {
  await database.$disconnect();
}
