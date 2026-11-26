import { PrismaPg } from "@prisma/adapter-pg";

import { env } from "../config/env.js";
import { PrismaClient } from "./generated/client.js";

export function createDatabase(
  databaseUrl = env.DATABASE_URL,
  connectionTimeoutMs = env.DATABASE_CONNECTION_TIMEOUT_MS,
): PrismaClient {
  const adapter = new PrismaPg({
    connectionString: databaseUrl,
    connectionTimeoutMillis: connectionTimeoutMs,
  });
  return new PrismaClient({ adapter });
}

export type Database = ReturnType<typeof createDatabase>;
