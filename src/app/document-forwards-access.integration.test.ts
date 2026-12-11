import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import request from "supertest";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { createTestSession } from "../../tests/support/test-sessions.js";
import {
  retentionMs,
  schedulerSecret,
  syntheticPdf,
  withRetentionBarrier,
} from "../../tests/support/triage-retention.js";
import { forwardListQuerySchema } from "../modules/document-triage/document-triage.forwards.schemas.js";
import { triagePageQuerySchema } from "../modules/document-triage/document-triage.schemas.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import type { Role } from "../shared/database/generated/enums.js";
import { createLogger } from "../shared/logging/logger.js";
import { createApp } from "./create-app.js";

type Who = "patricia" | "bruno" | "manager" | "finance" | "admin";

const problem = (name: string) =>
  `https://node-boilerplate.dev/problems/${name}`;
const summary = "Comprovante de pagamento sintético.\nSem pedido associado.";
const fileName = "comprovante-sigiloso.pdf";
let pdfBytes: Buffer;
let at: Date;

let postgres: TestPostgres | undefined;
let database: Database;
let app: ReturnType<typeof createApp>;
let logOutput = "";
const tokens = {} as Record<Who, string>;
const ids = {} as Record<Who, string>;

function postgresUrl() {
  if (!postgres) throw new Error("Test PostgreSQL is unavailable");
  return postgres.url;
}

async function createSession(who: Who, role: Role, email: string) {
  const session = await createTestSession(database, {
    role,
    email,
    sellerCode: role === "SELLER" ? who : null,
  });
  ids[who] = session.userId;
  tokens[who] = session.token;
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  pdfBytes = await syntheticPdf([summary.split("\n")[0] ?? summary]);
  await createSession("patricia", "SELLER", "patricia@example.test");
  await createSession("bruno", "SELLER", "bruno@example.test");
  await createSession("manager", "MANAGER", "gerente@example.test");
  await createSession("finance", "FINANCE", "sergio@example.test");
  await createSession("admin", "ADMIN", "admin@example.test");
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      logOutput += String(chunk);
      callback();
    },
  });
  app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      LOG_LEVEL: "info",
      SYNC_CRON_SECRET: schedulerSecret,
    }),
    documentTriage: { now: () => at },
    logger: createLogger({ LOG_LEVEL: "info" }, destination),
  });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  logOutput = "";
  at = new Date();
  await database.$executeRaw`TRUNCATE triage_documents CASCADE`;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function triage(
  owner: Who,
  options: {
    documentType?: "order" | "contract" | "other";
    deleteAfter?: Date;
    withSummary?: boolean;
    createdAt?: Date;
  } = {},
) {
  const id = randomUUID();
  const documentType = options.documentType ?? "other";
  const createdAt =
    options.createdAt ?? new Date(at.getTime() - retentionMs + 1);
  await database.triageDocument.create({
    data: {
      id,
      uploadedByUserId: ids[owner],
      fileName,
      sizeBytes: pdfBytes.length,
      pageCount: 1,
      sha256: "0".repeat(64),
      content: new Uint8Array(pdfBytes),
      status: "classified",
      documentType,
      createdAt,
      deleteAfter:
        options.deleteAfter ?? new Date(createdAt.getTime() + retentionMs),
      result: {
        id,
        fileName,
        createdAt: createdAt.toISOString(),
        status: "classified",
        documentType,
        reason: "Documento sintético.",
        customer: null,
        customerOptions: [],
        observations: [],
        steps: [],
        ...(documentType === "other" && options.withSummary !== false
          ? { forwarding: { summary, suggestedDestination: "FINANCE" } }
          : {}),
      },
    },
  });
  return id;
}

const as = (who: Who) => ({ Authorization: `Bearer ${tokens[who]}` });
const forward = (who: Who, body: unknown) =>
  request(app)
    .post("/api/v1/document-forwards")
    .set(as(who))
    .send(body as object);
const list = (who: Who, query: string) =>
  request(app).get(`/api/v1/document-forwards?${query}`).set(as(who));
const file = (who: Who, id: string) =>
  request(app).get(`/api/v1/document-forwards/${id}/file`).set(as(who));
const state = (who: Who, id: string) =>
  request(app).get(`/api/v1/document-forwards/${id}`).set(as(who));

const purge = () =>
  request(app)
    .post("/api/v1/document-triage/purge-expired")
    .set("X-Sync-Secret", schedulerSecret)
    .timeout(20_000);

async function expectForeignFileLikeMissing(documentId: string) {
  const requestId = "s3-43-file-not-found";
  const [foreign, missing] = await Promise.all([
    file("bruno", documentId).set("X-Request-Id", requestId),
    file("bruno", randomUUID()).set("X-Request-Id", requestId),
  ]);
  expect(foreign.status).toBe(404);
  expect(missing.status).toBe(404);
  expect(foreign.body).toEqual(missing.body);
  expect(foreign.text).toBe(missing.text);
  const semanticHeaders = (headers: typeof foreign.headers) => {
    return Object.fromEntries(
      Object.entries(headers).filter(
        ([name]) => name !== "date" && name !== "connection",
      ),
    );
  };
  expect(semanticHeaders(foreign.headers)).toEqual(
    semanticHeaders(missing.headers),
  );
  expect(foreign.headers["content-type"]).toMatch(
    /^application\/problem\+json/,
  );
  expect(foreign.headers["cache-control"]).toBe("no-store");
  expect(foreign.headers["content-disposition"]).toBeUndefined();
}

describe("confirming a forward", () => {
  it("records it for the uploader, repeats as 200 and refuses another destination (T05, T06)", async () => {
    const documentId = await triage("patricia");

    const created = await forward("patricia", {
      documentId,
      destination: "FINANCE",
    });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      documentId,
      destination: "FINANCE",
      summary,
      forwardedAt: expect.any(String),
      forwardedBy: { role: "SELLER" },
    });
    const repeated = await forward("patricia", {
      documentId,
      destination: "FINANCE",
    });
    expect(repeated.status).toBe(200);
    expect(repeated.body).toEqual(created.body);
    const other = await forward("patricia", {
      documentId,
      destination: "MANAGER",
    });
    expect(other.status).toBe(409);
    expect(other.body.type).toBe(problem("document-already-forwarded"));
    expect(await database.documentForward.count()).toBe(1);
  });

  it("answers the same 404 for a foreign, missing or expired document (T07)", async () => {
    const own = await triage("patricia");
    const expired = await triage("patricia", { deleteAfter: at });
    const bodies = [];
    for (const [who, documentId] of [
      ["bruno", own],
      ["patricia", randomUUID()],
      ["patricia", expired],
    ] as const) {
      const response = await forward(who, {
        documentId,
        destination: "FINANCE",
      });
      expect(response.status).toBe(404);
      bodies.push({ ...response.body, requestId: undefined });
    }
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);
    expect(await database.documentForward.count()).toBe(0);
    // Guard: the document is forwardable by its uploader, so the 404s above
    // come from ownership and expiry, not from a route that does not exist.
    expect(
      (await forward("patricia", { documentId: own, destination: "FINANCE" }))
        .status,
    ).toBe(201);
  });

  it("refuses an order, a contract, the wrong roles, a bad body and no session (T07)", async () => {
    const order = await triage("patricia", { documentType: "order" });
    const contract = await triage("patricia", { documentType: "contract" });
    const own = await triage("patricia");

    for (const documentId of [order, contract]) {
      const response = await forward("patricia", {
        documentId,
        destination: "FINANCE",
      });
      expect(response.status).toBe(409);
      expect(response.body.type).toBe(problem("document-not-forwardable"));
    }
    for (const who of ["finance", "admin"] as const) {
      expect(
        (await forward(who, { documentId: own, destination: "FINANCE" }))
          .status,
      ).toBe(403);
    }
    expect(
      (
        await request(app)
          .post("/api/v1/document-forwards")
          .send({ documentId: own, destination: "FINANCE" })
      ).status,
    ).toBe(401);
    for (const body of [
      {},
      { documentId: "not-a-uuid", destination: "FINANCE" },
      { documentId: own, destination: "ADMIN" },
      { documentId: own, destination: "FINANCE", extra: true },
    ]) {
      expect((await forward("patricia", body)).status).toBe(400);
    }
    expect(
      (
        await request(app)
          .post("/api/v1/document-forwards")
          .set(as("patricia"))
          .set("Content-Type", "text/plain")
          .send("documentId")
      ).status,
    ).toBe(415);
    expect(await database.documentForward.count()).toBe(0);
  });

  it("logs only the code, the id and the destination (T07)", async () => {
    const documentId = await triage("patricia");

    await forward("patricia", { documentId, destination: "FINANCE" });

    const lines = logOutput
      .split("\n")
      .filter((line) => line.includes("DOCUMENT_FORWARDED"));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      code: "DOCUMENT_FORWARDED",
      documentId,
      destination: "FINANCE",
    });
    for (const leak of [
      "patricia@example.test",
      "Comprovante",
      fileName,
      "%PDF",
    ]) {
      expect(logOutput).not.toContain(leak);
    }
  });
});

describe("the queues and the sender's list", () => {
  it("shows each role only what was addressed to it (T05, T09)", async () => {
    const toFinance = await triage("patricia");
    const toManager = await triage("bruno");
    await forward("patricia", {
      documentId: toFinance,
      destination: "FINANCE",
    });
    await forward("bruno", { documentId: toManager, destination: "MANAGER" });

    const finance = await list("finance", "box=received");
    const manager = await list("manager", "box=received");

    expect(finance.status).toBe(200);
    expect(
      finance.body.items.map((item: { documentId: string }) => item.documentId),
    ).toEqual([toFinance]);
    expect(finance.body.items[0]).toEqual({
      documentId: toFinance,
      fileName,
      destination: "FINANCE",
      summary,
      forwardedAt: expect.any(String),
      forwardedBy: { role: "SELLER" },
      fileAvailable: true,
    });
    expect(
      manager.body.items.map((item: { documentId: string }) => item.documentId),
    ).toEqual([toManager]);
    expect(JSON.stringify(finance.body)).not.toContain("@example.test");
  });

  it("pages the sender's own forwards by 20 in a stable order (T09)", async () => {
    const documents: string[] = [];
    for (let index = 0; index < 21; index += 1) {
      documents.push(await triage("patricia"));
    }
    await triage("bruno").then((documentId) =>
      forward("bruno", { documentId, destination: "FINANCE" }),
    );
    for (const documentId of documents) {
      await forward("patricia", { documentId, destination: "FINANCE" });
    }

    const first = await list("patricia", "box=sent");
    const second = await list("patricia", "box=sent&page=2");

    expect(first.body.totalPages).toBe(2);
    expect(first.body.items).toHaveLength(20);
    expect(second.body.items).toHaveLength(1);
    const seen = [...first.body.items, ...second.body.items].map(
      (item: { documentId: string }) => item.documentId,
    );
    expect(new Set(seen)).toEqual(new Set(documents));
    expect(seen).toHaveLength(21);
  });

  it("refuses the wrong box and the wrong roles (T09)", async () => {
    expect((await list("patricia", "box=received")).status).toBe(403);
    expect((await list("finance", "box=sent")).status).toBe(403);
    expect((await list("admin", "box=received")).status).toBe(403);
    expect((await list("admin", "box=sent")).status).toBe(403);
    expect((await list("finance", "box=other")).status).toBe(400);
    expect((await list("finance", "box=received&page=0")).status).toBe(400);
    expect(
      (await request(app).get("/api/v1/document-forwards?box=received")).status,
    ).toBe(401);
  });

  it("lists a manager-to-manager forward once in each box (T09)", async () => {
    const documentId = await triage("manager");
    const created = await forward("manager", {
      documentId,
      destination: "MANAGER",
    });
    expect(created.status).toBe(201);

    const sent = await list("manager", "box=sent");
    const received = await list("manager", "box=received");
    expect(sent.status).toBe(200);
    expect(received.status).toBe(200);
    expect(sent.body.items).toEqual([
      expect.objectContaining({ documentId, forwardedBy: { role: "MANAGER" } }),
    ]);
    expect(received.body.items).toEqual(sent.body.items);
    expect(await database.documentForward.findMany()).toMatchObject([
      { triageDocumentId: documentId, destination: "MANAGER" },
    ]);
  });

  it("keeps a manager's forward to finance out of the manager's received box (T09)", async () => {
    const toFinance = await triage("manager");
    expect(
      (
        await forward("manager", {
          documentId: toFinance,
          destination: "FINANCE",
        })
      ).status,
    ).toBe(201);

    const sent = await list("manager", "box=sent");
    expect(sent.body.items).toEqual([
      expect.objectContaining({
        documentId: toFinance,
        destination: "FINANCE",
        forwardedBy: { role: "MANAGER" },
      }),
    ]);
    expect((await list("manager", "box=received")).body.items).toEqual([]);
    expect(
      (await list("finance", "box=received")).body.items.map(
        (item: { documentId: string }) => item.documentId,
      ),
    ).toEqual([toFinance]);
  });
});

describe("the forwarded PDF", () => {
  it("is delivered only to the sender and the destination role (T08)", async () => {
    const documentId = await triage("patricia");
    await forward("patricia", { documentId, destination: "FINANCE" });

    for (const who of ["patricia", "finance"] as const) {
      const response = await file(who, documentId);
      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toContain("application/pdf");
      expect(response.headers["content-disposition"]).toContain("attachment");
      expect(Buffer.from(response.body as Buffer)).toEqual(pdfBytes);
    }
    expect((await file("manager", documentId)).status).toBe(404);
    expect((await file("bruno", documentId)).status).toBe(404);
    expect((await file("admin", documentId)).status).toBe(403);
    expect(
      (await request(app).get(`/api/v1/document-forwards/${documentId}/file`))
        .status,
    ).toBe(401);
  });

  it("is never delivered to finance for a document not forwarded to it (T08)", async () => {
    const notForwarded = await triage("patricia");
    const toManager = await triage("bruno");
    await forward("bruno", {
      documentId: toManager,
      destination: "MANAGER",
    });

    expect((await file("finance", notForwarded)).status).toBe(404);
    expect((await file("finance", toManager)).status).toBe(404);
    expect((await file("finance", randomUUID())).status).toBe(404);
    expect((await file("manager", toManager)).status).toBe(200);
    expect(
      (
        await request(app)
          .get(`/api/v1/document-triage/${notForwarded}`)
          .set(as("finance"))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/api/v1/document-triage/${toManager}/file`)
          .set(as("finance"))
      ).status,
    ).toBe(403);
  });

  it("enforces the exact forwarded-file deadline for both readers and hides it from another seller (T08, T10)", async () => {
    const deadline = new Date(at.getTime() + 1);
    const documentId = await triage("patricia", { deleteAfter: deadline });
    expect(
      (await forward("patricia", { documentId, destination: "MANAGER" }))
        .status,
    ).toBe(201);

    for (const who of ["patricia", "manager"] as const) {
      const response = await file(who, documentId);
      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toMatch(/^application\/pdf/);
      expect(response.headers["content-disposition"]).toContain("attachment");
      expect(response.body).toEqual(pdfBytes);
    }
    await expectForeignFileLikeMissing(documentId);

    at = deadline;
    vi.setSystemTime(at);
    for (const phase of ["before", "after"] as const) {
      if (phase === "after") {
        const response = await purge();
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ purged: 1 });
      }
      for (const who of ["patricia", "manager"] as const) {
        const response = await file(who, documentId);
        expect(response.status).toBe(410);
        expect(response.headers["content-type"]).toMatch(
          /^application\/problem\+json/,
        );
        expect(response.headers["content-disposition"]).toBeUndefined();
        expect(response.body.detail).toBe(
          "O arquivo foi apagado depois de 90 dias",
        );
        expect(response.text).not.toContain("%PDF");
      }
      const stored = await database.triageDocument.findUniqueOrThrow({
        where: { id: documentId },
      });
      expect(stored.content).toHaveLength(
        phase === "before" ? pdfBytes.length : 0,
      );
    }
    await expectForeignFileLikeMissing(documentId);
    expect(
      (await list("manager", "box=received")).body.items[0].fileAvailable,
    ).toBe(false);
  });
});

describe("the forward state of an own triage", () => {
  it("offers the panel before forwarding and shows the forward after (T13)", async () => {
    const documentId = await triage("patricia");

    const before = await state("patricia", documentId);
    await forward("patricia", { documentId, destination: "FINANCE" });
    const after = await state("patricia", documentId);

    expect(before.status).toBe(200);
    expect(before.body).toEqual({ canForward: true, forward: null });
    expect(after.body).toEqual({
      canForward: false,
      forward: { destination: "FINANCE", forwardedAt: expect.any(String) },
    });
  });

  it("does not offer it for an order and hides a document of someone else (T13)", async () => {
    const order = await triage("patricia", { documentType: "order" });
    const own = await triage("patricia");

    expect((await state("patricia", order)).body).toEqual({
      canForward: false,
      forward: null,
    });
    const foreign = await state("manager", own);
    expect(foreign.status).toBe(404);
    expect((await state("bruno", own)).status).toBe(404);
    expect((await state("finance", own)).status).toBe(403);
    expect((await state("admin", own)).status).toBe(403);
    expect((await state("patricia", randomUUID())).status).toBe(404);
  });

  it("keeps showing what was sent after the document expired (T13)", async () => {
    const documentId = await triage("patricia");
    await forward("patricia", { documentId, destination: "MANAGER" });
    await database.$executeRaw`
      UPDATE triage_documents SET delete_after = ${at}
      WHERE id = ${documentId}::uuid`;

    const response = await state("patricia", documentId);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      canForward: false,
      forward: { destination: "MANAGER", forwardedAt: expect.any(String) },
    });
  });
});

describe("forward and purge races (T06, T10)", () => {
  it("commits one destination for two overlapping HTTP requests", async () => {
    const documentId = await triage("patricia");
    await withRetentionBarrier(
      database,
      postgresUrl(),
      "forward-insert",
      async (barrier) => {
        const manager = barrier.start(
          forward("patricia", { documentId, destination: "MANAGER" }).timeout(
            20_000,
          ),
        );
        const finance = barrier.start(
          forward("patricia", { documentId, destination: "FINANCE" }).timeout(
            20_000,
          ),
        );
        await barrier.waitForBlocked(2);
        await barrier.release();
        const [first, second] = await Promise.all([manager, finance]);
        expect([first.status, second.status].sort()).toEqual([201, 409]);
        const winner = first.status === 201 ? first : second;
        const conflict = first.status === 409 ? first : second;
        expect(conflict.body.type).toBe(problem("document-already-forwarded"));
        const destination = winner.body.destination as "MANAGER" | "FINANCE";
        expect(await database.documentForward.findMany()).toMatchObject([
          { triageDocumentId: documentId, destination },
        ]);
        for (const who of ["manager", "finance"] as const) {
          const queue = await list(who, "box=received");
          expect(queue.status).toBe(200);
          expect(queue.body.items).toEqual(
            who.toUpperCase() === destination
              ? [expect.objectContaining({ documentId, destination })]
              : [],
          );
        }
        expect((await list("patricia", "box=sent")).body.items).toEqual([
          expect.objectContaining({ documentId, destination }),
        ]);
      },
    );
  });

  it("clears the summary copied by a forward that commits before purge", async () => {
    const deadline = new Date(at.getTime() + 1);
    const documentId = await triage("patricia", { deleteAfter: deadline });
    await withRetentionBarrier(
      database,
      postgresUrl(),
      "forward-insert",
      async (barrier) => {
        const confirming = barrier.start(
          forward("patricia", { documentId, destination: "MANAGER" }).timeout(
            20_000,
          ),
        );
        await barrier.waitForBlocked(1);

        at = deadline;
        vi.setSystemTime(at);
        const purging = barrier.start(purge());
        // The forward already holds FOR SHARE. The summary UPDATE must wait for it.
        await vi.waitFor(
          async () => {
            const [blocked] = await database.$queryRaw<{ count: number }[]>`
          SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE '%SET result = jsonb_set%'`;
            expect(blocked?.count).toBe(1);
          },
          { timeout: 8_000 },
        );
        await barrier.release();
        const [created, purged] = await Promise.all([confirming, purging]);
        expect(created.status).toBe(201);
        expect(created.body.summary).toBe(summary);
        expect(purged.status).toBe(200);
        expect(purged.body).toEqual({ purged: 1 });
      },
    );

    const document = await database.triageDocument.findUniqueOrThrow({
      where: { id: documentId },
      include: { forward: true },
    });
    expect(document.content).toHaveLength(0);
    expect(document.result).toMatchObject({ forwarding: { summary: null } });
    expect(document.forward).toMatchObject({
      destination: "MANAGER",
      summary: null,
    });
  });

  it("copies the cleared summary when a forward waits for an open purge", async () => {
    const deadline = new Date(at.getTime() + 1);
    const documentId = await triage("patricia", { deleteAfter: deadline });
    await withRetentionBarrier(
      database,
      postgresUrl(),
      "forward-summary-update",
      async (barrier) => {
        at = deadline;
        vi.setSystemTime(at);
        // The purge has cleared the summary in the result, row still locked.
        const purging = barrier.start(purge());
        await barrier.waitForBlocked(1);

        at = new Date(deadline.getTime() - 1);
        const confirming = barrier.start(
          forward("patricia", { documentId, destination: "MANAGER" }).timeout(
            20_000,
          ),
        );
        // FOR SHARE waits for the purge, then reads the cleared summary.
        await vi.waitFor(
          async () => {
            const [blocked] = await database.$queryRaw<{ count: number }[]>`
          SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE '%FOR SHARE%'`;
            expect(blocked?.count).toBe(1);
          },
          { timeout: 8_000 },
        );
        await barrier.release();
        const [created, purged] = await Promise.all([confirming, purging]);
        expect(created.status).toBe(201);
        expect(created.body.summary).toBeNull();
        expect(purged.status).toBe(200);
        expect(purged.body).toEqual({ purged: 1 });
      },
    );

    const document = await database.triageDocument.findUniqueOrThrow({
      where: { id: documentId },
      include: { forward: true },
    });
    expect(document.content).toHaveLength(0);
    expect(document.forward).toMatchObject({
      destination: "MANAGER",
      summary: null,
    });
  });

  it("rejects forwarding at the exact deadline without waiting for an open purge", async () => {
    const documentId = await triage("patricia", { deleteAfter: at });
    vi.setSystemTime(at);
    await withRetentionBarrier(
      database,
      postgresUrl(),
      "result-update",
      async (barrier) => {
        const purging = barrier.start(purge());
        await barrier.waitForBlocked(1);
        const rejected = await forward("patricia", {
          documentId,
          destination: "MANAGER",
        }).timeout(8_000);
        expect(rejected.status).toBe(404);
        await barrier.release();
        const purged = await purging;
        expect(purged.status).toBe(200);
        expect(purged.body).toEqual({ purged: 1 });
      },
    );
    const document = await database.triageDocument.findUniqueOrThrow({
      where: { id: documentId },
      include: { forward: true },
    });
    expect(document.content).toHaveLength(0);
    expect(document.result).toMatchObject({ forwarding: { summary: null } });
    expect(document.forward).toBeNull();
  });
});

describe("S3-43-A1 pagination ceiling", () => {
  const highestSafePage = Number.MAX_SAFE_INTEGER;
  const pageCeiling = 10_000;
  const paths = ["document-forwards?box=sent&", "document-triage?"];
  const schemas = [
    [forwardListQuerySchema, { box: "sent" }],
    [triagePageQuerySchema, {}],
  ] as const;

  async function expectRejectedBeforeQuery(page: number) {
    const documentId = await triage("patricia");
    await forward("patricia", { documentId, destination: "MANAGER" }).expect(
      201,
    );
    const forwardsQuery = vi.spyOn(database, "$queryRaw");
    const triageQuery = vi.spyOn(database.triageDocument, "findMany");
    for (const path of paths) {
      const response = await request(app)
        .get(`/api/v1/${path}page=${page}`)
        .set(as("patricia"));
      expect.soft(response.status, path).toBe(400);
      expect
        .soft(response.headers["content-type"], path)
        .toMatch(/^application\/problem\+json/);
    }
    expect.soft(forwardsQuery).not.toHaveBeenCalled();
    expect.soft(triageQuery).not.toHaveBeenCalled();
  }

  it("rejects a page above the safe-integer range with 400 before either paginated query", async () => {
    for (const [schema, query] of schemas) {
      expect(
        schema.safeParse({ ...query, page: String(highestSafePage + 1) })
          .success,
      ).toBe(false);
    }
    await expectRejectedBeforeQuery(highestSafePage + 1);
  });

  // S3-43-A1: any safe integer used to reach the paginated query, with an
  // OFFSET of up to about 1.8e17. Both schemas now stop at pageCeiling.
  it("S3-43-A1 accepts the ceiling page and rejects the next one in both schemas", () => {
    for (const [schema, query] of schemas) {
      expect(
        schema.safeParse({ ...query, page: String(pageCeiling) }).success,
      ).toBe(true);
      for (const page of [pageCeiling + 1, highestSafePage]) {
        expect(
          schema.safeParse({ ...query, page: String(page) }).success,
          String(page),
        ).toBe(false);
      }
    }
  });

  it("S3-43-A1 answers 400 to page=9007199254740991 before either paginated query", async () => {
    await expectRejectedBeforeQuery(highestSafePage);
  });

  it("S3-43-A1 answers 200 with no items on the ceiling page", async () => {
    for (const path of paths) {
      const response = await request(app)
        .get(`/api/v1/${path}page=${pageCeiling}`)
        .set(as("patricia"));
      expect(response.status, path).toBe(200);
      expect(response.body.items, path).toEqual([]);
    }
  });
});
