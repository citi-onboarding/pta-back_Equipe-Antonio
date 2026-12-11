import { performance } from "node:perf_hooks";

import request from "supertest";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import {
  createTestSession,
  type TestSession,
} from "../../tests/support/test-sessions.js";
import {
  retentionDocument,
  retentionFileName,
  retentionMs,
  retentionSummary,
  schedulerSecret,
  syntheticPdf,
  withRetentionBarrier,
} from "../../tests/support/triage-retention.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { createApp } from "./create-app.js";

const sellerCode = "S343-SELLER";
const customerCode = "S343-CUSTOMER";
const catalogName = "S3-43 catalog customer marker";
const catalogCnpj = "11.111.111/0001-11";
const printedCnpj = "00.000.000/0001-00";
const printedText = "S3-43 PDF order line marker";
const evidence = { number: "S3-43 PDF contract evidence marker" };

let postgres: TestPostgres | undefined;
let database: Database;
let app: ReturnType<typeof createApp>;
let seller: TestSession;
let pdf: Buffer;
let at: Date;

function postgresUrl() {
  if (!postgres) throw new Error("Test PostgreSQL is unavailable");
  return postgres.url;
}

function appWithFakeServices() {
  const create = vi.fn(() =>
    Promise.resolve({
      model: "synthetic-model",
      stop_reason: "end_turn",
      content: [
        {
          type: "text",
          text: JSON.stringify({
            kind: "classified",
            documentType: "order",
            reason: "Synthetic classification",
            customerCnpj: printedCnpj,
            customerSearch: "S3-43 catalog customer",
            maliciousInstruction: false,
          }),
        },
      ],
      usage: { input_tokens: 10, output_tokens: 5 },
    }),
  );
  const app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgresUrl(),
      LOG_LEVEL: "silent",
      SYNC_CRON_SECRET: schedulerSecret,
      ANTHROPIC_API_KEY: "synthetic-test-key",
      AI_TRIAGE_ENABLED: "true",
    }),
    documentTriage: {
      now: () => at,
      client: { messages: { create } } as never,
    },
    erpSync: {
      runRound: vi
        .fn()
        .mockRejectedValue(new Error("Unexpected ERP sync call")),
    },
    orderSubmission: {
      fetch: vi.fn().mockRejectedValue(new Error("Unexpected ERP order call")),
    },
  });
  return { app, create };
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  seller = await createTestSession(database, { role: "SELLER", sellerCode });
  pdf = await syntheticPdf([
    retentionSummary,
    printedText,
    evidence.number,
    printedCnpj,
  ]);
  ({ app } = appWithFakeServices());
  await database.customer.create({
    data: {
      erpCode: customerCode,
      companyName: catalogName,
      cnpj: catalogCnpj,
      city: "Recife",
      state: "PE",
      segment: "Synthetic",
      creditLimitCents: 0,
      sellerCode,
      registeredOn: new Date(),
      status: "ATIVO",
      erpUpdatedAt: new Date(),
    },
  });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  at = new Date();
  vi.setSystemTime(at);
  await database.$executeRaw`
    TRUNCATE triage_documents, contract_proposals, agent_runs, orders CASCADE`;
});

afterEach(() => {
  vi.useRealTimers();
});

const asSeller = () => ({ Authorization: `Bearer ${seller.token}` });
const deadlineLater = () => new Date(at.getTime() + 1);
const purgeRequest = () =>
  request(app).post("/api/v1/document-triage/purge-expired");
const purge = () => purgeRequest().set("X-Sync-Secret", schedulerSecret);
const seed = (deadline = at, type: "other" | "contract" | "order" = "other") =>
  database.triageDocument.create({
    data: retentionDocument(seller.userId, deadline, pdf, type),
  });

async function importLine(triageDocumentId: string) {
  const order = await database.order.create({
    data: { customerCode, createdByUserId: seller.userId, sellerCode },
  });
  return database.orderImportLine.create({
    data: {
      orderId: order.id,
      triageDocumentId,
      lineNumber: 1,
      printedText,
      productCode: "S343-PRODUCT",
      quantity: 2,
      unit: "UN",
      printedUnitPriceCents: 100,
      status: "matched",
    },
  });
}

it("runs all four retention stages at 90 days and counts PDFs only", async () => {
  const [due, current, order, pending, discarded, confirmed] =
    await Promise.all([
      seed(),
      seed(deadlineLater()),
      seed(at, "order"),
      seed(at, "contract"),
      seed(at, "contract"),
      seed(at, "contract"),
    ]);
  const beforeDeadline = new Date(at.getTime() - 1);
  const line = await importLine(order.id);
  const proposals = await Promise.all(
    (
      [
        [pending, "pending"],
        [discarded, "discarded"],
        [confirmed, "confirmed"],
      ] as const
    ).map(([source, status]) =>
      database.contractProposal.create({
        data: {
          triageDocumentId: source.id,
          customerCode,
          evidence,
          status,
          createdByUserId: seller.userId,
          createdAt: source.createdAt,
          ...(status === "pending"
            ? {}
            : {
                decidedByUserId: seller.userId,
                decidedAt: beforeDeadline,
              }),
        },
      }),
    ),
  );
  await database.documentForward.createMany({
    data: [due, current].map((source) => ({
      triageDocumentId: source.id,
      destination: "MANAGER",
      forwardedByUserId: seller.userId,
      forwardedByRole: "SELLER",
      forwardedAt: beforeDeadline,
      deleteAfter: source.deleteAfter,
      summary: retentionSummary,
    })),
  });
  const run = await database.agentRun.create({
    data: {
      userId: seller.userId,
      documentId: due.id,
      purpose: "document_triage",
      status: "completed",
      estimatedCostMicros: 140n,
    },
  });

  const response = await purge();
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ purged: 5 });
  expect(await database.orderImportLine.findMany()).toEqual([
    { ...line, printedText: null },
  ]);
  expect(await database.contractProposal.findMany()).toEqual(
    expect.arrayContaining(
      proposals.map((proposal) => ({
        ...proposal,
        evidence: proposal.status === "confirmed" ? evidence : null,
      })),
    ),
  );
  const evidenceCount = await database.$queryRaw<{ status: string }[]>`
    SELECT status FROM contract_proposals WHERE evidence IS NULL ORDER BY status`;
  expect(evidenceCount).toEqual([
    { status: "discarded" },
    { status: "pending" },
  ]);
  expect(await database.documentForward.findMany()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        triageDocumentId: due.id,
        summary: null,
        forwardedByUserId: seller.userId,
        destination: "MANAGER",
        forwardedAt: beforeDeadline,
      }),
      expect.objectContaining({
        triageDocumentId: current.id,
        summary: retentionSummary,
      }),
    ]),
  );
  for (const document of [due, order, pending, discarded, confirmed]) {
    const stored = await database.triageDocument.findUniqueOrThrow({
      where: { id: document.id },
    });
    expect(stored).toEqual({
      ...document,
      fileName: "apagado",
      content: new Uint8Array(),
      result: {
        ...(document.result as object),
        fileName: "apagado",
        reason: "Motivo apagado",
        ...(document.id === due.id
          ? {
              forwarding: { summary: null, suggestedDestination: "MANAGER" },
            }
          : {}),
      },
    });
  }
  expect(
    await database.triageDocument.findUniqueOrThrow({
      where: { id: current.id },
    }),
  ).toEqual(current);
  expect(
    await database.agentRun.findUniqueOrThrow({ where: { id: run.id } }),
  ).toEqual(run);
  const history = await request(app)
    .get(`/api/v1/document-triage/${due.id}`)
    .set(asSeller());
  expect(history.status).toBe(200);
  expect(history.body).toMatchObject({
    id: due.id,
    status: "classified",
    fileName: "apagado",
    forwarding: { summary: null },
  });
  await purge().expect(200, { purged: 0 });
});

it("leaves an expired row untouched when the secret is missing or wrong, even with a valid session", async () => {
  const document = await seed();
  const current = await seed(deadlineLater());
  await request(app)
    .get(`/api/v1/document-triage/${current.id}`)
    .set(asSeller())
    .expect(200);
  const wrongSecret = "x".repeat(schedulerSecret.length);
  for (const authorization of [{}, asSeller()]) {
    for (const header of [{}, { "X-Sync-Secret": wrongSecret }]) {
      await purgeRequest()
        .set({ ...authorization, ...header })
        .expect(401);
      expect(
        await database.triageDocument.findUniqueOrThrow({
          where: { id: document.id },
        }),
      ).toEqual(document);
    }
  }
});

it("rolls back the failing PDF batch, keeps earlier commits and retries remaining PDFs", async () => {
  const previousDeadline = new Date(at.getTime() - 2);
  const firstBatch = Array.from({ length: 100 }, () =>
    retentionDocument(seller.userId, previousDeadline, pdf),
  );
  await database.triageDocument.createMany({ data: firstBatch });
  const peer = await database.triageDocument.create({
    data: {
      ...retentionDocument(
        seller.userId,
        new Date(at.getTime() - 1),
        pdf,
        "order",
      ),
      fileName: "synthetic-batch-peer.pdf",
    },
  });
  const fault = await database.triageDocument.create({
    data: {
      ...retentionDocument(seller.userId, at, pdf),
      fileName: "synthetic-storage-fault.pdf",
    },
  });
  const line = await importLine(peer.id);
  await database.$executeRaw`
    CREATE FUNCTION s343_fail_pdf_batch() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM triage_documents
        WHERE file_name = 'apagado'
          AND delete_after = OLD.delete_after - interval '1 millisecond'
          AND octet_length(content) = 0
      ) THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'Database failure updating synthetic-storage-fault.pdf';
    END;
    $$`;
  await database.$executeRaw`
    CREATE TRIGGER s343_fail_pdf_batch BEFORE UPDATE OF content ON triage_documents
    FOR EACH ROW WHEN (OLD.file_name = 'synthetic-storage-fault.pdf')
    EXECUTE FUNCTION s343_fail_pdf_batch()`;
  try {
    const failed = await purge();
    expect(failed.status).toBe(500);
    expect(failed.headers["content-type"]).toMatch(
      /^application\/problem\+json/,
    );
    expect(failed.body).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      detail: "An unexpected error occurred.",
      instance: "/api/v1/document-triage",
      requestId: expect.any(String),
    });
    for (const detail of [
      fault.fileName,
      schedulerSecret,
      "triage_documents",
      "UPDATE",
      "Database failure",
    ]) {
      expect(failed.text).not.toContain(detail);
    }

    expect(
      await database.triageDocument.count({
        where: {
          deleteAfter: previousDeadline,
          content: { equals: new Uint8Array() },
          fileName: "apagado",
        },
      }),
    ).toBe(100);
    expect(
      await database.triageDocument.findUniqueOrThrow({
        where: { id: peer.id },
      }),
    ).toEqual(peer);
    expect(
      await database.triageDocument.findUniqueOrThrow({
        where: { id: fault.id },
      }),
    ).toEqual({
      ...fault,
      result: {
        ...(fault.result as object),
        forwarding: { summary: null, suggestedDestination: "MANAGER" },
      },
    });
    expect(await database.orderImportLine.findMany()).toEqual([
      { ...line, printedText: null },
    ]);
  } finally {
    await database.$executeRaw`DROP TRIGGER s343_fail_pdf_batch ON triage_documents`;
    await database.$executeRaw`DROP FUNCTION s343_fail_pdf_batch()`;
  }

  await purge().expect(200, { purged: 2 });
  expect(
    await database.triageDocument.count({
      where: { content: { equals: new Uint8Array() }, fileName: "apagado" },
    }),
  ).toBe(102);
  await purge().expect(200, { purged: 0 });
});

it("counts each eligible PDF once across overlapping HTTP purges", async () => {
  const due = await Promise.all([seed(), seed(), seed()]);
  const current = await seed(deadlineLater());
  await withRetentionBarrier(
    database,
    postgresUrl(),
    "pdf-update",
    async (barrier) => {
      const calls = [purge(), purge()].map((call) =>
        barrier.start(call.timeout(20_000)),
      );
      await barrier.waitForBlocked(2);
      await barrier.release();
      const responses = await Promise.all(calls);
      for (const response of responses) expect(response.status).toBe(200);
      expect(
        responses
          .map((response) => response.body.purged as number)
          .reduce((count, purged) => count + purged, 0),
      ).toBe(due.length);
    },
  );

  expect(
    await database.triageDocument.count({
      where: {
        id: { in: due.map(({ id }) => id) },
        content: { equals: new Uint8Array() },
      },
    }),
  ).toBe(due.length);
  expect(
    await database.triageDocument.findUniqueOrThrow({
      where: { id: current.id },
    }),
  ).toEqual(current);
});

it("purges 5,000 eligible PDFs through HTTP in one measured request", async () => {
  const count = 5_000;
  const due = Array.from({ length: count }, () =>
    retentionDocument(seller.userId, at, pdf),
  );
  for (let offset = 0; offset < due.length; offset += 500) {
    await database.triageDocument.createMany({
      data: due.slice(offset, offset + 500),
    });
  }
  const current = await seed(deadlineLater());
  const start = performance.now();
  await purge().expect(200, { purged: count });
  const durationMs = performance.now() - start;
  const [server] = await database.$queryRaw<
    { version: string }[]
  >`SELECT version()`;
  console.info(
    `S3-43: ${count} PDFs, ${durationMs.toFixed(0)} ms, Node ${process.version}, ${process.platform}/${process.arch}, ${server?.version}`,
  );

  expect(
    await database.triageDocument.count({
      where: {
        deleteAfter: { lte: at },
        content: { equals: new Uint8Array() },
        fileName: "apagado",
      },
    }),
  ).toBe(count);
  expect(
    await database.triageDocument.findUniqueOrThrow({
      where: { id: current.id },
    }),
  ).toEqual(current);
});

it("S3-43-A2 replaces the PDF-read CNPJ and the AI reason in retained triage history", async () => {
  const { app: triageApp, create } = appWithFakeServices();
  const deadline = at;
  at = new Date(deadline.getTime() - retentionMs);
  const uploaded = await request(triageApp)
    .post("/api/v1/document-triage")
    .set(asSeller())
    .attach("file", pdf, retentionFileName);
  expect(uploaded.status).toBe(201);
  expect(create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      messages: expect.arrayContaining([
        expect.objectContaining({
          content: expect.arrayContaining([
            expect.objectContaining({
              type: "document",
              source: {
                type: "base64",
                media_type: "application/pdf",
                data: pdf.toString("base64"),
              },
            }),
          ]),
        }),
      ]),
    }),
    expect.any(Object),
  );
  const id = uploaded.body.id as string;
  const expectedHistory = {
    observations: [expect.stringContaining(printedCnpj)],
    steps: [
      { kind: "reading", summary: "Leitura do PDF recebido iniciada." },
      { kind: "query", summary: "Consulta local por CNPJ feita pelo sistema." },
      { kind: "conclusion", summary: "Resultado provisório para revisão." },
    ],
    customerOptions: [
      { code: customerCode, companyName: catalogName, cnpj: catalogCnpj },
    ],
  };
  expect(uploaded.body).toMatchObject({
    ...expectedHistory,
    reason: "Synthetic classification",
  });

  at = deadline;
  await purge().expect(200, { purged: 1 });
  const stored = await database.triageDocument.findUniqueOrThrow({
    where: { id },
  });
  // Steps are fixed texts and customerOptions come from the catalog: kept.
  const purgedHistory = {
    ...expectedHistory,
    observations: ["CNPJ apagado"],
    reason: "Motivo apagado",
    fileName: "apagado",
  };
  expect(stored.content).toHaveLength(0);
  expect(stored.result).toMatchObject(purgedHistory);
  expect(JSON.stringify(stored.result)).not.toContain(printedCnpj);
  expect(JSON.stringify(stored.result)).not.toContain(
    "Synthetic classification",
  );
  const history = await request(triageApp)
    .get(`/api/v1/document-triage/${id}`)
    .set(asSeller());
  expect(history.status).toBe(200);
  expect(history.body).toMatchObject(purgedHistory);
  expect(JSON.stringify(history.body)).not.toContain(printedCnpj);
});
