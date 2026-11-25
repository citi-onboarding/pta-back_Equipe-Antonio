import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { GenericContainer, Wait } from "testcontainers";

const prismaCli = fileURLToPath(
  new URL("../../node_modules/prisma/build/index.js", import.meta.url),
);

export interface TestPostgres {
  url: string;
  stop: () => Promise<void>;
}

export async function startMigratedPostgres(): Promise<TestPostgres> {
  const container = await new GenericContainer("postgres:17-alpine")
    .withEnvironment({
      POSTGRES_USER: "postgres",
      POSTGRES_PASSWORD: "postgres",
      POSTGRES_DB: "erp_sync_test",
    })
    .withExposedPorts(5432)
    .withWaitStrategy(
      Wait.forLogMessage(/database system is ready to accept connections/, 2),
    )
    .start();
  const url = `postgresql://postgres:postgres@${container.getHost()}:${String(container.getMappedPort(5432))}/erp_sync_test`;

  execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });

  return {
    url,
    stop: async () => {
      await container.stop();
    },
  };
}
