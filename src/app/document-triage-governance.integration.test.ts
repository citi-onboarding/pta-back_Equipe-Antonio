import { createHash, randomBytes } from "node:crypto";
import { Writable } from "node:stream";

import { PDFDocument } from "pdf-lib";
import request from "supertest";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { createLogger } from "../shared/logging/logger.js";
import { createApp } from "./create-app.js";

let postgres: TestPostgres | undefined;
let database: Database;
let token: string;
let sellerId: string;
let pdf: Buffer;

function postgresUrl(): string {
  if (!postgres) throw new Error("Test PostgreSQL is not available.");
  return postgres.url;
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  const user = await database.user.create({
    data: {
      email: "triage-governance@example.test",
      passwordHash: "not-used",
      role: "SELLER",
      sellerCode: "S001",
    },
  });
  sellerId = user.id;
  token = randomBytes(32).toString("base64url");
  await database.session.create({
    data: {
      userId: user.id,
      tokenDigest: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  const document = await PDFDocument.create();
  document.addPage().drawText("Synthetic order");
  pdf = Buffer.from(await document.save());
});

afterEach(async () => {
  await database.agentRun.deleteMany();
  await database.triageDocument.deleteMany();
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function appWithResponses(
  responses: unknown[],
  spendLimitMicros = 18_000_000,
  // Well above the cost of the recorded answers, and below the smallest limit.
  reserveMicros = Math.min(1_000_000, spendLimitMicros - 1),
) {
  const create = vi
    .fn()
    .mockImplementation(() => Promise.resolve(responses.shift()));
  const app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgresUrl(),
      LOG_LEVEL: "silent",
      ANTHROPIC_API_KEY: "synthetic-test-key",
      AI_TRIAGE_ENABLED: "true",
      AI_SPEND_LIMIT_MICROS: String(spendLimitMicros),
      AI_RUN_RESERVE_MICROS: String(reserveMicros),
    }),
    documentTriage: { client: { messages: { create } } as never },
  });
  return { app, create };
}

function response(value: unknown, inputTokens = 10, outputTokens = 5) {
  return {
    model: "synthetic-model",
    stop_reason: "end_turn",
    content: [{ type: "text", text: JSON.stringify(value) }],
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
  };
}

function classified() {
  return {
    kind: "classified",
    documentType: "order",
    reason: "Pedido sintético.",
    customerCnpj: null,
    customerSearch: null,
    maliciousInstruction: false,
  };
}

async function upload(app: ReturnType<typeof createApp>, content = pdf) {
  return request(app)
    .post("/api/v1/document-triage")
    .set("Authorization", `Bearer ${token}`)
    .attach("file", content, "synthetic.pdf");
}

it("records the real HTTP triage run, safe steps and priced model usage", async () => {
  const { app, create } = appWithResponses([response(classified())]);
  const result = await upload(app);

  expect(result.status).toBe(201);
  expect(result.body.status).toBe("classified");
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]?.[0].messages[0].content[0]).toMatchObject({
    type: "document",
    cache_control: { type: "ephemeral" },
  });
  const runs = await database.agentRun.findMany({ include: { steps: true } });
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({
    documentId: result.body.id,
    userId: sellerId,
    status: "completed",
    inputTokens: 10n,
    outputTokens: 5n,
    estimatedCostMicros: 140n,
  });
  expect(runs[0]?.steps.map((step) => step.kind)).toEqual([
    "reading",
    "conclusion",
  ]);
});

it("warns, under the ai-runs module, when another model answers", async () => {
  let logOutput = "";
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      logOutput += chunk.toString();
      callback();
    },
  });
  const app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgresUrl(),
      LOG_LEVEL: "info",
      ANTHROPIC_API_KEY: "synthetic-test-key",
      AI_TRIAGE_ENABLED: "true",
    }),
    documentTriage: {
      client: {
        messages: { create: vi.fn().mockResolvedValue(response(classified())) },
      } as never,
    },
    logger: createLogger({ LOG_LEVEL: "info" }, destination),
  });

  expect((await upload(app)).body.status).toBe("classified");
  await new Promise((resolve) => setImmediate(resolve));

  const warning = logOutput
    .split("\n")
    .find((line) => line.includes("AI_MODEL_PRICE_MISMATCH"));
  expect(JSON.parse(warning ?? "{}")).toMatchObject({
    module: "ai-runs",
    configuredModel: "claude-opus-5-5",
    responseModel: "synthetic-model",
  });
});

it("prices cached tokens and analyzes the next upload normally", async () => {
  const cached = {
    ...response(classified()),
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_creation_input_tokens: 1_000,
      cache_read_input_tokens: 500,
    },
  };
  const { app } = appWithResponses([cached, response(classified())]);

  expect((await upload(app)).body.status).toBe("classified");
  expect((await upload(app)).body.status).toBe("classified");

  const runs = await database.agentRun.findMany({
    orderBy: { startedAt: "asc" },
  });
  // 140 for input and output, plus 1,000 x 5 and 500 x 0.2.
  expect(runs.map((run) => [run.status, run.estimatedCostMicros])).toEqual([
    ["completed", 5_240n],
    ["completed", 140n],
  ]);
});

it("stops a run that spent its reservation before the next call", async () => {
  const lookup = {
    model: "synthetic-model",
    stop_reason: "tool_use",
    content: [
      {
        type: "tool_use",
        id: "synthetic-lookup",
        name: "findCustomerByCnpj",
        input: { cnpj: "00.000.000/0001-91" },
      },
    ],
    usage: { input_tokens: 10, output_tokens: 5 },
  };
  const { app, create } = appWithResponses(
    [lookup, response(classified())],
    18_000_000,
    100,
  );
  const result = await upload(app);

  expect(result.status).toBe(201);
  expect(result.body.status).toBe("failed");
  expect(create).toHaveBeenCalledTimes(1);
  expect(await database.agentRun.findFirstOrThrow()).toMatchObject({
    status: "failed",
    errorKind: "run_budget_exceeded",
    estimatedCostMicros: 140n,
    reservedMicros: 0n,
  });
});

it("retries only one malformed final result in the same run", async () => {
  const { app, create } = appWithResponses([
    response({ invalid: true }),
    response(classified()),
  ]);
  const result = await upload(app);

  expect(result.status).toBe(201);
  expect(result.body.status).toBe("classified");
  expect(create).toHaveBeenCalledTimes(2);
  const runs = await database.agentRun.findMany();
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({
    status: "completed",
    inputTokens: 20n,
    outputTokens: 10n,
    estimatedCostMicros: 280n,
  });
});

it("ends after two malformed final results without a business result", async () => {
  const { app, create } = appWithResponses([
    response({ invalid: true }),
    response({ invalid: true }),
  ]);
  const result = await upload(app);

  expect(result.status).toBe(201);
  expect(result.body.status).toBe("failed");
  expect(create).toHaveBeenCalledTimes(2);
  const runs = await database.agentRun.findMany();
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({
    status: "failed",
    errorKind: "invalid_output",
    inputTokens: 20n,
    estimatedCostMicros: 280n,
  });
});

it("refuses an upload with US$18 already spent, storing no PDF and calling nothing", async () => {
  await database.agentRun.create({
    data: {
      documentId: "00000000-0000-4000-8000-000000000099",
      userId: sellerId,
      purpose: "document_triage",
      status: "completed",
      estimatedCostMicros: 18_000_000n,
    },
  });
  const { app, create } = appWithResponses([response(classified())]);
  const result = await upload(app);

  expect(result.status).toBe(503);
  expect(result.body.detail).toBe("Limite de uso da IA atingido");
  expect(create).not.toHaveBeenCalled();
  expect(await database.triageDocument.count()).toBe(0);
  const refused = await database.agentRun.findMany({
    where: { status: "refused" },
  });
  expect(refused).toHaveLength(1);
  expect(refused[0]).toMatchObject({
    documentId: null,
    errorKind: "spend_limit",
  });
});

it("denies an undeclared model tool without invoking it or retrying", async () => {
  const { app, create } = appWithResponses([
    {
      model: "synthetic-model",
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: "synthetic-tool",
          name: "sendOrderToErp",
          input: {},
        },
      ],
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  ]);
  const result = await upload(app);

  expect(result.status).toBe(201);
  expect(result.body.status).toBe("failed");
  expect(create).toHaveBeenCalledTimes(1);
  const run = await database.agentRun.findFirstOrThrow({
    include: { steps: true },
  });
  expect(run.status).toBe("failed");
  expect(run.errorKind).toBe("unknown_tool");
  expect(run.steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        toolName: "sendOrderToErp",
        allowed: false,
      }),
    ]),
  );
});

it("keeps no CNPJ that a document slipped into a tool name", async () => {
  const { app } = appWithResponses([
    {
      model: "synthetic-model",
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: "synthetic-tool",
          name: "approve_CNPJ_60941423000138",
          input: {},
        },
      ],
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  ]);
  const result = await upload(app);

  expect(result.status).toBe(201);
  const run = await database.agentRun.findFirstOrThrow({
    include: { steps: true },
  });
  expect(run.steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ toolName: "unknown_tool", allowed: false }),
    ]),
  );
  expect(JSON.stringify(run.steps)).not.toContain("60941423000138");
  expect(JSON.stringify(result.body)).not.toContain("60941423000138");
});

it.each([
  { name: "a readable PDF", content: undefined },
  {
    name: "a PDF that cannot be read",
    content: Buffer.from("%PDF-1.7\ncorrupt synthetic pages"),
  },
])(
  "records nothing for $name while the key is set and the triage switch is off",
  async ({ content }) => {
    const create = vi.fn();
    const app = createApp({
      database,
      environment: parseEnvironment({
        NODE_ENV: "test",
        DATABASE_URL: postgresUrl(),
        LOG_LEVEL: "silent",
        ANTHROPIC_API_KEY: "synthetic-test-key",
      }),
      documentTriage: { client: { messages: { create } } as never },
    });
    const result = await upload(app, content);

    expect(result.status).toBe(503);
    expect(create).not.toHaveBeenCalled();
    expect(await database.triageDocument.count()).toBe(0);
    expect(await database.agentRun.count()).toBe(0);
  },
);

it("returns 503 before storing a PDF when the model key is absent", async () => {
  const app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgresUrl(),
      LOG_LEVEL: "silent",
    }),
  });
  const result = await upload(app);

  expect(result.status).toBe(503);
  expect(await database.triageDocument.count()).toBe(0);
  expect(await database.agentRun.count()).toBe(0);
});

const thinkingBlock = {
  type: "thinking",
  thinking: "SYNTHETIC_REASONING_SENTINEL",
  signature: "synthetic-signature",
};

it("records the tool step and completes after an invalid tool input", async () => {
  const invalidInput = {
    model: "synthetic-model",
    stop_reason: "tool_use",
    content: [
      thinkingBlock,
      {
        type: "tool_use",
        id: "synthetic-lookup",
        name: "findCustomerByCnpj",
        input: { cnpj: 123 },
      },
    ],
    usage: { input_tokens: 10, output_tokens: 5 },
  };
  const answer = response(classified());
  const { app, create } = appWithResponses([
    invalidInput,
    { ...answer, content: [thinkingBlock, ...answer.content] },
  ]);
  const result = await upload(app);

  expect(result.status).toBe(201);
  expect(result.body.status).toBe("classified");
  expect(create).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[1]?.[0].messages.at(-1).content[0]).toMatchObject({
    type: "tool_result",
    tool_use_id: "synthetic-lookup",
    is_error: true,
  });
  const run = await database.agentRun.findFirstOrThrow({
    include: { steps: { orderBy: { position: "asc" } } },
  });
  expect(run).toMatchObject({ status: "completed", errorKind: null });
  expect(run.steps.map((step) => [step.kind, step.toolName])).toEqual([
    ["reading", null],
    ["tool", "findCustomerByCnpj"],
    ["conclusion", null],
  ]);
  expect(JSON.stringify([run.steps, result.body])).not.toContain(
    "SYNTHETIC_REASONING_SENTINEL",
  );
});

it("pays once for an answer cut by max_tokens and keeps no business result", async () => {
  const cut = {
    model: "synthetic-model",
    stop_reason: "max_tokens",
    content: [thinkingBlock],
    usage: { input_tokens: 10, output_tokens: 16_000 },
  };
  const { app, create } = appWithResponses([cut, response(classified())]);
  const result = await upload(app);

  expect(result.status).toBe(201);
  expect(result.body).toMatchObject({ status: "failed", documentType: null });
  expect(create).toHaveBeenCalledTimes(1);
  const run = await database.agentRun.findFirstOrThrow({
    include: { steps: true },
  });
  expect(run).toMatchObject({
    status: "failed",
    errorKind: "truncated",
    outputTokens: 16_000n,
    estimatedCostMicros: 320_040n,
    reservedMicros: 0n,
  });
  expect(JSON.stringify([run.steps, result.body])).not.toContain(
    "SYNTHETIC_REASONING_SENTINEL",
  );
});
