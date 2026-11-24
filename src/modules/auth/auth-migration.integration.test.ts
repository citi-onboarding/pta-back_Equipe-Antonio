import { execFileSync } from "node:child_process";

import { Pool } from "pg";
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("authentication migration", () => {
  let container: StartedTestContainer | undefined;
  let database: Pool;

  beforeAll(async () => {
    container = await new GenericContainer("postgres:17-alpine")
      .withEnvironment({
        POSTGRES_USER: "postgres",
        POSTGRES_PASSWORD: "postgres",
        POSTGRES_DB: "integration",
      })
      .withExposedPorts(5432)
      .withWaitStrategy(
        Wait.forLogMessage(/database system is ready to accept connections/, 2),
      )
      .start();

    const connectionString = new URL(
      "postgresql://postgres:postgres@localhost/integration",
    );
    connectionString.hostname = container.getHost();
    connectionString.port = String(container.getMappedPort(5432));

    execFileSync(
      process.execPath,
      ["node_modules/prisma/build/index.js", "migrate", "deploy"],
      { env: { ...process.env, DATABASE_URL: connectionString.href } },
    );
    database = new Pool({ connectionString: connectionString.href });
  });

  afterAll(async () => {
    try {
      await database?.end();
    } finally {
      await container?.stop();
    }
  });

  it("defines the four supported roles on users", async () => {
    const { rows } = await database.query<{ role: string }>(`
      SELECT enum.enumlabel AS role
      FROM information_schema.columns AS column_info
      JOIN pg_namespace AS namespace ON namespace.nspname = column_info.udt_schema
      JOIN pg_type AS role_type
        ON role_type.typnamespace = namespace.oid AND role_type.typname = column_info.udt_name
      JOIN pg_enum AS enum ON enum.enumtypid = role_type.oid
      WHERE column_info.table_schema = 'public'
        AND column_info.table_name = 'users'
        AND column_info.column_name = 'role'
      ORDER BY enum.enumlabel
    `);

    expect(rows.map(({ role }) => role)).toEqual([
      "ADMIN",
      "FINANCE",
      "MANAGER",
      "SELLER",
    ]);
  });

  it("enforces unique email addresses for users", async () => {
    const { rows } = await database.query<{ indexdef: string }>(`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'users'
    `);

    expect(rows.map(({ indexdef }) => indexdef)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^CREATE UNIQUE INDEX .* USING btree \((?:lower\(\()?email\b/,
        ),
      ]),
    );
  });

  it("requires sessions to reference an existing user", async () => {
    const { rows } = await database.query<{ definition: string }>(`
      SELECT pg_get_constraintdef(constraint_info.oid) AS definition
      FROM pg_constraint AS constraint_info
      WHERE constraint_info.conrelid = to_regclass('public.sessions')
        AND constraint_info.confrelid = to_regclass('public.users')
        AND constraint_info.contype = 'f'
    `);

    expect(rows).toContainEqual({
      definition: expect.stringMatching(
        /^FOREIGN KEY \(user_id\) REFERENCES (?:public\.)?users\(id\)/,
      ),
    });
  });
});
