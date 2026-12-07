import { createHash } from "node:crypto";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { Writable } from "node:stream";

import { PDFDocument } from "pdf-lib";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { createLogger } from "../shared/logging/logger.js";
import { createApp } from "./create-app.js";

const sessionToken = "a".repeat(43);
const environment: Environment = {
  NODE_ENV: "test",
  SERVER_HOST: "0.0.0.0",
  SERVER_PORT: 3001,
  LOG_LEVEL: "silent",
  CORS_ORIGINS: "http://localhost:5173",
  SESSION_TTL_HOURS: 2,
  TRUST_PROXY_HOPS: 0,
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/test",
  AI_PRICE_INPUT_PER_MTOK_MICROS: 4_000_000,
  AI_PRICE_OUTPUT_PER_MTOK_MICROS: 20_000_000,
  AI_SPEND_LIMIT_MICROS: 18_000_000,
  AI_RUN_RESERVE_MICROS: 1_000_000,
  AI_TRIAGE_USER_LIMIT_PER_HOUR: 10,
  AI_TRIAGE_ENABLED: false,
  ERP_ORDER_WRITES: "off",
  DATABASE_CONNECTION_TIMEOUT_MS: 5_000,
  CONTRACT_NOTICE_WARNING_DAYS: 30,
  corsOrigins: ["http://localhost:5173"],
};
const configuredEnvironment = {
  ...environment,
  ANTHROPIC_API_KEY: "synthetic-test-key",
};
const enabledEnvironment = {
  ...configuredEnvironment,
  AI_TRIAGE_ENABLED: true,
};

function signedInDatabase(role: "SELLER" | "FINANCE" | "ADMIN" = "SELLER") {
  const create = vi.fn();
  const updateMany = vi.fn().mockResolvedValue({ count: 1 });
  let userId = "00000000-0000-4000-8000-000000000001";
  const transaction = {
    session: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: vi.fn(() =>
        Promise.resolve({
          user: { id: userId, email: "seller@example.test", role },
        }),
      ),
    },
  };
  const database = {
    $transaction: vi.fn((run: (client: typeof transaction) => unknown) =>
      Promise.resolve(run(transaction)),
    ),
    triageDocument: { create, updateMany },
  } as unknown as Database;
  const signInAs = (id: string) => {
    userId = id;
  };
  return { database, create, updateMany, signInAs };
}

// A triage service built from fakes. An unreadable PDF is stored without ever
// reaching the analyzer, so none of these is called in those tests.
function enabledTriage() {
  return {
    analyzer: { analyze: vi.fn() },
    governance: { assertCanStart: vi.fn(), execute: vi.fn() },
    customers: { findByCnpj: vi.fn(), searchByName: vi.fn() },
  };
}

describe("document triage PDF admission", () => {
  it("answers 503 and logs only the code and model when the model has no price", async () => {
    let logOutput = "";
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        logOutput += chunk.toString();
        callback();
      },
    });
    const { database, create } = signedInDatabase();
    const triage = enabledTriage();
    const app = createApp({
      database,
      environment: {
        ...enabledEnvironment,
        LOG_LEVEL: "info",
        AI_MODEL: "claude-unlisted-1",
        AI_PRICE_INPUT_PER_MTOK_MICROS: undefined,
        AI_PRICE_OUTPUT_PER_MTOK_MICROS: undefined,
      },
      documentTriage: triage,
      logger: createLogger({ LOG_LEVEL: "info" }, destination),
    });
    const pdf = await PDFDocument.create();
    pdf.addPage();

    const response = await request(app)
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", Buffer.from(await pdf.save()), "unpriced.pdf");

    expect(response.status).toBe(503);
    expect(create).not.toHaveBeenCalled();
    expect(triage.analyzer.analyze).not.toHaveBeenCalled();
    expect(logOutput).toContain('"code":"AI_MODEL_WITHOUT_PRICE"');
    expect(logOutput).toContain('"model":"claude-unlisted-1"');
    expect(logOutput).not.toContain("synthetic-test-key");
  });

  it("stores the upload when an unlisted model has its four prices", async () => {
    const { database, create } = signedInDatabase();
    create.mockImplementation(({ data }) =>
      Promise.resolve({ id: "00000000-0000-4000-8000-000000000002", ...data }),
    );
    const app = createApp({
      database,
      environment: {
        ...enabledEnvironment,
        AI_MODEL: "claude-unlisted-1",
        AI_PRICE_CACHE_WRITE_PER_MTOK_MICROS: 1,
        AI_PRICE_CACHE_READ_PER_MTOK_MICROS: 1,
      },
      documentTriage: enabledTriage(),
    });

    const response = await request(app)
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", Buffer.from("%PDF-1.7\ncorrupt synthetic pages"), {
        filename: "priced.pdf",
        contentType: "application/pdf",
      });

    expect(response.status).toBe(201);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("keeps a Portuguese filename through multipart storage and JSON", async () => {
    const { database, create } = signedInDatabase();
    const id = "00000000-0000-4000-8000-000000000002";
    create.mockImplementation(({ data }) => Promise.resolve({ id, ...data }));
    const response = await request(
      createApp({
        database,
        environment: enabledEnvironment,
        documentTriage: enabledTriage(),
      }),
    )
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", Buffer.from("%PDF-1.7\ncorrupt synthetic pages"), {
        filename: "São João.pdf",
        contentType: "application/pdf",
      });
    expect(response.status).toBe(201);
    expect(response.body.fileName).toBe("São João.pdf");
    expect(create.mock.calls[0]?.[0].data.fileName).toBe("São João.pdf");
  });
  it.each(["FINANCE", "ADMIN"] as const)(
    "rejects a %s upload before storing or analyzing",
    async (role) => {
      const { database, create } = signedInDatabase(role);
      const pdf = await PDFDocument.create();
      pdf.addPage();
      const response = await request(
        createApp({ database, environment: configuredEnvironment }),
      )
        .post("/api/v1/document-triage")
        .set("Authorization", `Bearer ${sessionToken}`)
        .attach("file", Buffer.from(await pdf.save()), "forbidden.pdf");

      expect(response.status).toBe(403);
      expect(response.type).toBe("application/problem+json");
      expect(create).not.toHaveBeenCalled();
    },
  );
  it("rejects a non-PDF media type before storing the upload", async () => {
    const { database, create } = signedInDatabase();
    const app = createApp({ database, environment: enabledEnvironment });

    const response = await request(app)
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", Buffer.from("%PDF-1.7\nsynthetic test bytes"), {
        filename: "sample.pdf",
        contentType: "application/octet-stream",
      });

    expect(response.status).toBe(415);
    expect(response.type).toBe("application/problem+json");
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects a PDF media type with a false signature", async () => {
    const { database, create } = signedInDatabase();
    const response = await request(
      createApp({ database, environment: enabledEnvironment }),
    )
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", Buffer.from("not a PDF"), {
        filename: "disguised.pdf",
        contentType: "application/pdf",
      });

    expect(response.status).toBe(415);
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects an upload with no file", async () => {
    const { database, create } = signedInDatabase();
    const response = await request(
      createApp({ database, environment: enabledEnvironment }),
    )
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .field("note", "synthetic");

    expect(response.status).toBe(400);
    expect(response.type).toBe("application/problem+json");
    expect(response.body).toMatchObject({ status: 400, title: "Bad Request" });
    expect(response.body.errors).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects more than one file", async () => {
    const { database, create } = signedInDatabase();
    const response = await request(
      createApp({ database, environment: enabledEnvironment }),
    )
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", Buffer.from("%PDF-1.7\nfirst"), "one.pdf")
      .attach("file", Buffer.from("%PDF-1.7\nsecond"), "two.pdf");

    expect(response.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("stores an unreadable PDF with its hash and a 90-day deadline", async () => {
    const { database, create } = signedInDatabase();
    const content = Buffer.from("%PDF-1.7\ncorrupt synthetic pages");
    const id = "00000000-0000-4000-8000-000000000002";
    create.mockImplementation(({ data }) => Promise.resolve({ id, ...data }));

    const response = await request(
      createApp({
        database,
        environment: enabledEnvironment,
        documentTriage: enabledTriage(),
      }),
    )
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", content, {
        filename: "unreadable.pdf",
        contentType: "application/pdf",
      });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      id,
      status: "unreadable",
      documentType: null,
      reason: "Não foi possível ler este arquivo",
      customer: null,
      customerOptions: [],
    });
    expect(JSON.stringify(response.body)).not.toContain(
      content.toString("base64"),
    );
    expect(create).toHaveBeenCalledTimes(1);
    const data = create.mock.calls[0]?.[0].data;
    expect(Buffer.from(data.content)).toEqual(content);
    expect(data.sha256).toBe(
      createHash("sha256").update(content).digest("hex"),
    );
    expect(data.pageCount).toBeNull();
    expect(data.status).toBe("unreadable");
    expect(data.deleteAfter.getTime() - data.createdAt.getTime()).toBe(
      90 * 24 * 60 * 60 * 1_000,
    );
  });

  it("rejects an upload over 10,000,000 bytes before storage", async () => {
    const { database, create } = signedInDatabase();
    const oversized = Buffer.alloc(10_000_001, 0x20);
    oversized.write("%PDF-1.7\n", 0, "ascii");

    const response = await request(
      createApp({ database, environment: enabledEnvironment }),
    )
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", oversized, {
        filename: "oversized.pdf",
        contentType: "application/pdf",
      });

    expect(response.status).toBe(413);
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "a PDF that cannot be read",
      content: Buffer.from("%PDF-1.7\ncorrupt synthetic pages"),
    },
    { name: "a readable PDF", content: undefined },
  ])(
    "answers 503 and stores nothing for $name when the key is present but the triage service is not available",
    async ({ content }) => {
      const { database, create } = signedInDatabase();
      const document = await PDFDocument.create();
      document.addPage();

      const response = await request(
        createApp({ database, environment: configuredEnvironment }),
      )
        .post("/api/v1/document-triage")
        .set("Authorization", `Bearer ${sessionToken}`)
        .attach("file", content ?? Buffer.from(await document.save()), {
          filename: "not-available.pdf",
          contentType: "application/pdf",
        });

      expect(response.status).toBe(503);
      expect(response.type).toBe("application/problem+json");
      expect(create).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      name: "a PDF that cannot be read",
      content: Buffer.from("%PDF-1.7\ncorrupt synthetic pages"),
    },
    { name: "a readable PDF", content: undefined },
  ])(
    "answers 503, stores nothing and calls nothing for $name while the triage switch is off",
    async ({ content }) => {
      const { database, create } = signedInDatabase();
      const triage = enabledTriage();
      const document = await PDFDocument.create();
      document.addPage();

      const response = await request(
        createApp({
          database,
          environment: configuredEnvironment,
          documentTriage: triage,
        }),
      )
        .post("/api/v1/document-triage")
        .set("Authorization", `Bearer ${sessionToken}`)
        .attach("file", content ?? Buffer.from(await document.save()), {
          filename: "switched-off.pdf",
          contentType: "application/pdf",
        });

      expect(response.status).toBe(503);
      expect(response.type).toBe("application/problem+json");
      expect(create).not.toHaveBeenCalled();
      expect(triage.governance.execute).not.toHaveBeenCalled();
      expect(triage.analyzer.analyze).not.toHaveBeenCalled();
    },
  );

  it("answers 503 before storage when the Anthropic key is absent", async () => {
    const { database, create } = signedInDatabase();
    const document = await PDFDocument.create();
    document.addPage();

    const response = await request(createApp({ database, environment }))
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", Buffer.from(await document.save()), "valid.pdf");

    expect(response.status).toBe(503);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("document triage encrypted PDFs", () => {
  async function encryptedPdf(): Promise<Buffer> {
    const document = await PDFDocument.create();
    document.addPage();
    // pdf-lib cannot encrypt. An /Encrypt entry in the trailer is what it
    // checks, and what a password-protected PDF carries.
    document.context.trailerInfo.Encrypt = document.context.register(
      document.context.obj({ Filter: "Standard", V: 1, R: 2 }),
    );
    return Buffer.from(await document.save());
  }

  it("stores an encrypted PDF as unreadable and never calls the model", async () => {
    const { database, create } = signedInDatabase();
    const id = "00000000-0000-4000-8000-000000000002";
    create.mockImplementation(({ data }) => Promise.resolve({ id, ...data }));
    const triage = enabledTriage();
    const content = await encryptedPdf();
    // The fixture is encrypted for pdf-lib, not just a corrupt file.
    await expect(PDFDocument.load(content)).rejects.toThrow(/is encrypted/);

    const response = await request(
      createApp({
        database,
        environment: enabledEnvironment,
        documentTriage: triage,
      }),
    )
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", content, {
        filename: "protected.pdf",
        contentType: "application/pdf",
      });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      status: "unreadable",
      documentType: null,
      reason: "Não foi possível ler este arquivo",
    });
    expect(create.mock.calls[0]?.[0].data).toMatchObject({
      status: "unreadable",
      pageCount: null,
    });
    // The Claude API does not accept an encrypted PDF, so it is not sent.
    expect(triage.governance.execute).not.toHaveBeenCalled();
    expect(triage.analyzer.analyze).not.toHaveBeenCalled();
  });
});

describe("document triage upload limit per user", () => {
  function limitedApp(limit: number, environment = enabledEnvironment) {
    const context = signedInDatabase();
    context.create.mockImplementation(({ data }) =>
      Promise.resolve({ id: "00000000-0000-4000-8000-000000000002", ...data }),
    );
    const app = createApp({
      database: context.database,
      environment: { ...environment, AI_TRIAGE_USER_LIMIT_PER_HOUR: limit },
      documentTriage: enabledTriage(),
    });
    return { app, ...context };
  }

  function send(app: ReturnType<typeof createApp>, content: Buffer) {
    return request(app)
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", content, {
        filename: "synthetic.pdf",
        contentType: "application/pdf",
      });
  }

  const small = Buffer.from("%PDF-1.7\ncorrupt synthetic pages");
  const large = Buffer.alloc(9_999_000, 0x20);
  large.write("%PDF-1.7\n", 0, "ascii");

  it("refuses the upload over the hourly limit of one user and lets another through", async () => {
    const { app, create, signInAs } = limitedApp(2);
    expect((await send(app, small)).status).toBe(201);
    expect((await send(app, small)).status).toBe(201);

    // A large body: the refusal must reach a client that is still sending.
    const refused = await send(app, large);

    expect(refused.status).toBe(429);
    expect(refused.type).toBe("application/problem+json");
    expect(refused.body).toMatchObject({
      status: 429,
      title: "Too Many Requests",
      detail: "Limite de envios por hora atingido.",
    });
    expect(create).toHaveBeenCalledTimes(2);

    signInAs("00000000-0000-4000-8000-000000000009");
    expect((await send(app, small)).status).toBe(201);
  });

  it("does not count disabled uploads toward the hourly limit", async () => {
    const { app, create } = limitedApp(1, configuredEnvironment);
    // The triage switch is off.
    expect((await send(app, small)).status).toBe(503);

    expect((await send(app, small)).status).toBe(503);
    expect(create).not.toHaveBeenCalled();

    const read = await request(app)
      .get("/api/v1/document-triage/not-a-uuid")
      .set("Authorization", `Bearer ${sessionToken}`);
    expect(read.status).toBe(400);
  });

  it("does not count a file refused by the upload checks", async () => {
    const { app } = limitedApp(1);
    const notPdf = Buffer.from("not a PDF");

    expect((await send(app, notPdf)).status).toBe(415);
    expect((await send(app, small)).status).toBe(201);
    expect((await send(app, small)).status).toBe(429);
  });
});

it("discards an 8 MB upload without opening or storing a PDF when disabled", async () => {
  const open = vi.spyOn(PDFDocument, "load");
  const { database, create } = signedInDatabase();
  const triage = enabledTriage();
  const app = createApp({
    database,
    environment: configuredEnvironment,
    documentTriage: triage,
  });
  const large = Buffer.alloc(8_000_000, 0x20);
  large.write("%PDF-1.7\n");
  try {
    const result = await request(app)
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .attach("file", large, {
        filename: "synthetic.pdf",
        contentType: "application/pdf",
      });
    expect(result.status).toBe(503);
    expect(result.type).toBe("application/problem+json");
    expect(open).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(triage.analyzer.analyze).not.toHaveBeenCalled();
  } finally {
    open.mockRestore();
  }
});

it("limits the entire disabled upload, including non-multipart bodies", async () => {
  const { database, create } = signedInDatabase();
  const app = createApp({ database, environment: configuredEnvironment });
  for (const [bytes, status] of [
    [10_065_536, 503],
    [10_065_537, 413],
  ] as const) {
    const result = await request(app)
      .post("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`)
      .set("Content-Type", "application/octet-stream")
      .send(Buffer.alloc(bytes));
    expect(result.status).toBe(status);
    expect(result.type).toBe("application/problem+json");
  }
  expect(create).not.toHaveBeenCalled();
});

it("returns a private 500 when the direct unreadable response violates the schema", async () => {
  const { database, create, updateMany } = signedInDatabase();
  const id = "00000000-0000-4000-8000-000000000002";
  create.mockResolvedValue({ id, fileName: null, createdAt: new Date() });
  let logs = "";
  const logger = createLogger(
    { LOG_LEVEL: "info" },
    new Writable({
      write(chunk, _encoding, callback) {
        logs += chunk.toString();
        callback();
      },
    }),
  );
  const app = createApp({
    database,
    logger,
    environment: enabledEnvironment,
    documentTriage: enabledTriage(),
  });
  const result = await request(app)
    .post("/api/v1/document-triage")
    .set("Authorization", `Bearer ${sessionToken}`)
    .attach("file", Buffer.from("%PDF-1.7\nprivate synthetic PDF"), {
      filename: "private-file-name.pdf",
      contentType: "application/pdf",
    });
  expect(result.status).toBe(500);
  expect(result.type).toBe("application/problem+json");
  expect(result.body.detail).toBe("An unexpected error occurred.");
  expect(logs).toContain("TRIAGE_RESULT_SCHEMA_INVALID");
  expect(logs).toContain('"paths":[["fileName"]]');
  expect(logs).not.toContain("private-file-name.pdf");
  expect(logs).not.toContain("private synthetic PDF");
  expect(updateMany).toHaveBeenCalledOnce();
});

it.each([
  { bytes: 10_065_536, status: 503 },
  { bytes: 10_065_537, status: 413 },
])(
  "answers $status for a $bytes-byte chunked disabled upload",
  async ({ bytes, status }) => {
    const { database, create } = signedInDatabase();
    const app = createApp({ database, environment: configuredEnvironment });
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (address === null || typeof address === "string")
        throw new Error("Expected a TCP address.");
      const reply = await new Promise<{
        status: number | undefined;
        body: string;
        connection: string | undefined;
      }>((resolve, reject) => {
        const client = httpRequest(
          {
            host: address.address,
            port: address.port,
            method: "POST",
            path: "/api/v1/document-triage/",
            headers: {
              Authorization: `Bearer ${sessionToken}`,
              "Content-Type": "application/json",
              "Transfer-Encoding": "chunked",
            },
            signal: AbortSignal.timeout(5_000),
          },
          (response) => {
            response.setEncoding("utf8");
            let body = "";
            response.on("data", (chunk: string) => {
              body += chunk;
            });
            response.on("error", reject);
            response.on("end", () => {
              resolve({
                status: response.statusCode,
                body,
                connection: response.headers.connection,
              });
              client.destroy();
            });
          },
        );
        client.on("error", reject);
        if (status === 413) {
          // Leave the body open. The server must reject without waiting for its end.
          client.write(Buffer.alloc(bytes));
        } else {
          client.end(Buffer.alloc(bytes));
        }
      });
      expect(reply.status).toBe(status);
      if (status === 413) expect(reply.connection).toBe("close");
      expect(JSON.parse(reply.body)).toMatchObject({ status });
      expect(create).not.toHaveBeenCalled();
    } finally {
      server.closeAllConnections();
      server.close();
    }
  },
);
