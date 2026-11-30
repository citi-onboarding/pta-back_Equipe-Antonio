import { execFileSync } from "node:child_process";

import { fetchPath } from "./container-health.mjs";

const apiOrigin = "http://127.0.0.1:3001";
const image = "node-boilerplate:smoke";
const migrationImage = "node-boilerplate:migration-smoke";
const network = "node-boilerplate-smoke";
const databaseContainer = "node-boilerplate-smoke-db";
const apiContainer = "node-boilerplate-smoke-api";

function docker(args, options = {}) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    stdio: options.quiet ? "ignore" : "inherit",
  });
}

function cleanup() {
  for (const container of [apiContainer, databaseContainer]) {
    try {
      docker(["rm", "--force", container], { quiet: true });
    } catch {
      // The container may not exist during idempotent cleanup.
    }
  }
  try {
    docker(["network", "rm", network], { quiet: true });
  } catch {
    // The network may not exist during idempotent cleanup.
  }
}

cleanup();
try {
  docker(["build", "--tag", image, "."]);
  docker(["build", "--target", "migration", "--tag", migrationImage, "."]);
  docker(["network", "create", network]);
  docker([
    "run",
    "--detach",
    "--name",
    databaseContainer,
    "--network",
    network,
    "--env",
    "POSTGRES_PASSWORD=postgres",
    "--env",
    "POSTGRES_DB=node_boilerplate",
    "postgres:17-alpine",
  ]);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      docker(
        [
          "exec",
          databaseContainer,
          "pg_isready",
          "-U",
          "postgres",
          "-d",
          "node_boilerplate",
        ],
        { quiet: true },
      );
      break;
    } catch {
      if (attempt === 29) throw new Error("PostgreSQL did not become ready.");
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  const databaseUrl = `postgresql://postgres:postgres@${databaseContainer}:5432/node_boilerplate`;
  docker([
    "run",
    "--rm",
    "--network",
    network,
    "--env",
    `DATABASE_URL=${databaseUrl}`,
    migrationImage,
  ]);
  docker([
    "run",
    "--detach",
    "--name",
    apiContainer,
    "--network",
    network,
    "--publish",
    "3001:3001",
    "--env",
    `DATABASE_URL=${databaseUrl}`,
    "--env",
    "CORS_ORIGINS=http://localhost:5173",
    "--env",
    "TRUST_PROXY_HOPS=0",
    image,
  ]);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const response = await fetchPath(apiOrigin, "/health/ready");
      if (response.ok) break;
    } catch {
      // Retry until the API is ready or the bounded loop expires.
    }
    if (attempt === 29) throw new Error("API did not become ready.");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  for (const [path, expectedStatus] of [
    ["/health/live", 200],
    ["/health/ready", 200],
    // The runtime image sets NODE_ENV=production, which closes the API docs.
    ["/openapi.json", 404],
    ["/docs/", 404],
  ]) {
    const response = await fetchPath(apiOrigin, path);
    if (response.status !== expectedStatus) {
      throw new Error(
        `${path} returned ${response.status}, expected ${expectedStatus}.`,
      );
    }
  }
  console.log("Production container smoke test passed.");
} finally {
  cleanup();
}
