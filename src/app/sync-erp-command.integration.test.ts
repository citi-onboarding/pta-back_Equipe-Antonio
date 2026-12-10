import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";

const apiKey = "synthetic-cli-key";

const recordsByPath: Record<string, unknown> = {
  "/v1/clientes": {
    codigo: "C0701",
    razaoSocial: "Synthetic CLI Customer",
    cnpj: "00000000000191",
    cidade: "Recife",
    uf: "PE",
    segmento: "Revenda",
    limiteCreditoCentavos: 500_000,
    vendedor: "V01",
    dataCadastro: "2026-10-01",
    status: "ATIVO",
    atualizadoEm: "2026-11-25T12:00:00Z",
  },
  "/v1/produtos": {
    codigo: "P00701",
    descricao: "Synthetic CLI Product",
    categoria: "Cabos",
    unidade: "UN",
    precoTabelaCentavos: 1_990,
    ativo: true,
    atualizadoEm: "2026-11-25T12:00:00Z",
  },
  "/v1/titulos": {
    numero: 900701,
    cliente: "C0701",
    pedidoErp: 47001,
    parcela: "1/1",
    valorCentavos: 1_990,
    emissao: "2026-11-25",
    vencimento: "2026-12-25",
    pagamento: null,
    status: "EM_ABERTO",
    atualizadoEm: "2026-11-25T12:00:00Z",
  },
};

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let erp: Server | undefined;
let erpUrl = "";
const erpRequests: { path: string; key: string | undefined }[] = [];

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  erp = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://erp.local").pathname;
    const key = request.headers["x-api-key"];
    erpRequests.push({ path, key: typeof key === "string" ? key : undefined });
    if (key !== apiKey) {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ mensagem: "Invalid key." }));
      return;
    }
    const record = recordsByPath[path];
    response.writeHead(record ? 200 : 404, {
      "Content-Type": "application/json",
    });
    response.end(
      JSON.stringify({
        dados: record ? [record] : [],
        pagina: 1,
        tamanho: 20,
        total: record ? 1 : 0,
        totalPaginas: 1,
      }),
    );
  });
  await new Promise<void>((resolve) => {
    erp?.listen(0, "127.0.0.1", resolve);
  });
  const { port } = erp.address() as AddressInfo;
  erpUrl = `http://127.0.0.1:${String(port)}`;
});

afterAll(async () => {
  await database?.$disconnect();
  await new Promise<void>((resolve) => {
    if (erp)
      erp.close(() => {
        resolve();
      });
    else resolve();
  });
  await postgres?.stop();
});

function connectedDatabase(): Database {
  if (!database || !postgres) throw new Error("Database was not started.");
  return database;
}

function runSyncCommand(
  overrides: Record<string, string>,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", ["sync:erp"], {
      shell: true,
      env: {
        ...process.env,
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        DATABASE_URL: postgres?.url ?? "",
        // Set, so dotenv keeps it: a short secret in a local .env would stop
        // the command before the round.
        SYNC_CRON_SECRET: "",
        ...overrides,
      },
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, output });
    });
  });
}

it("runs one round from the command line with the same rules as the scheduler", async () => {
  const db = connectedDatabase();
  const before = erpRequests.length;

  const { code, output } = await runSyncCommand({
    ERP_API_URL: erpUrl,
    ERP_API_KEY: apiKey,
  });

  expect(output).toContain("ERP synchronization completed");
  expect(output).not.toContain(apiKey);
  expect(code).toBe(0);
  const requests = erpRequests.slice(before);
  expect(requests.map((request) => request.path)).toEqual([
    "/v1/clientes",
    "/v1/produtos",
    "/v1/titulos",
    // S3-19: the order count reads the listing after the three resources. This
    // fake ERP has no orders, answers 404, and the round still completes.
    "/v1/pedidos",
  ]);
  expect(requests.every((request) => request.key === apiKey)).toBe(true);
  expect(await db.customer.count({ where: { erpCode: "C0701" } })).toBe(1);
  expect(await db.product.count({ where: { erpCode: "P00701" } })).toBe(1);
  expect(await db.receivable.count({ where: { erpNumber: 900701 } })).toBe(1);
  expect(await db.erpSyncStatus.findUnique({ where: { id: 1 } })).toMatchObject(
    { lastOutcome: "completed" },
  );
});

it("logs the round result to stderr without the team key", async () => {
  const { code, output } = await runSyncCommand({
    ERP_API_URL: erpUrl,
    ERP_API_KEY: apiKey,
    LOG_LEVEL: "info",
  });

  expect(code).toBe(0);
  expect(output).toContain('"event":"round_finished"');
  expect(output).toContain('"status":"completed"');
  expect(output).not.toContain(apiKey);
});

it("explains missing ERP settings without contacting the ERP", async () => {
  const before = erpRequests.length;

  const { code, output } = await runSyncCommand({
    ERP_API_URL: "",
    ERP_API_KEY: apiKey,
  });

  expect(output).toContain("ERP_API_URL");
  expect(output).not.toContain(apiKey);
  expect(code).toBe(1);
  expect(erpRequests.length).toBe(before);
});

it("exits with a failure code and the failure kind when the ERP rejects the key", async () => {
  const rejectedKey = "rejected-cli-key";

  const { code, output } = await runSyncCommand({
    ERP_API_URL: erpUrl,
    ERP_API_KEY: rejectedKey,
  });

  expect(output).toContain(
    "ERP synchronization failed (rejected_credentials).",
  );
  expect(output).not.toContain(rejectedKey);
  expect(code).toBe(1);
});

it("exits with a failure code while another round holds the lease", async () => {
  const db = connectedDatabase();
  await db.erpSyncLease.upsert({
    where: { id: 1 },
    create: {
      owner: "another-round",
      expiresAt: new Date(Date.now() + 3_600_000),
    },
    update: {
      owner: "another-round",
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  const before = erpRequests.length;
  try {
    const { code, output } = await runSyncCommand({
      ERP_API_URL: erpUrl,
      ERP_API_KEY: apiKey,
    });

    expect(output).toContain(
      "ERP synchronization skipped: another round is running.",
    );
    expect(code).toBe(1);
    expect(erpRequests.length).toBe(before);
  } finally {
    await db.erpSyncLease.deleteMany();
  }
});

it("exits successfully and reports the end of a retained rate-limit cooldown", async () => {
  const db = connectedDatabase();
  const cooldownUntil = new Date(Date.now() + 3_600_000);
  await db.erpSyncStatus.upsert({
    where: { id: 1 },
    create: {
      lastAttemptAt: new Date(),
      lastOutcome: "failed",
      lastFailureKind: "rate_limited",
      cooldownUntil,
    },
    update: { cooldownUntil },
  });
  const before = erpRequests.length;
  try {
    const { code, output } = await runSyncCommand({
      ERP_API_URL: erpUrl,
      ERP_API_KEY: apiKey,
    });

    expect(output).toContain(
      `ERP synchronization skipped: the ERP rate limit lasts until ${cooldownUntil.toISOString()}.`,
    );
    expect(code).toBe(0);
    expect(erpRequests.length).toBe(before);
  } finally {
    await db.erpSyncStatus.update({
      where: { id: 1 },
      data: { cooldownUntil: null },
    });
  }
});

it("keeps a run record for a round started from the command line", async () => {
  const db = connectedDatabase();
  const before = await db.syncRun.count();

  const { code } = await runSyncCommand({
    ERP_API_URL: erpUrl,
    ERP_API_KEY: apiKey,
  });

  expect(code).toBe(0);
  expect(await db.syncRun.count()).toBe(before + 1);
  expect(
    await db.syncRun.findFirst({ orderBy: [{ id: "desc" }] }),
  ).toMatchObject({
    kind: "erp_sync",
    result: "completed",
    customersSaved: 1,
    productsSaved: 1,
    receivablesSaved: 1,
  });
});
