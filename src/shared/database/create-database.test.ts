import { expect, it } from "vitest";

import { createDatabase } from "./create-database.js";

it("creates a Prisma client from the configured database URL", async () => {
  const database = createDatabase();
  try {
    expect(typeof database.$connect).toBe("function");
    expect(typeof database.user.findUnique).toBe("function");
  } finally {
    await database.$disconnect();
  }
});
