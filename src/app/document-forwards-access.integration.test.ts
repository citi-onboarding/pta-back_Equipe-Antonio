import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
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
const pdfBytes = Buffer.from("%PDF-1.7 synthetic receipt");

let postgres: TestPostgres | undefined;
let database: Database;
let app: ReturnType<typeof createApp>;
let logOutput = "";
const tokens = {} as Record<Who, string>;
const ids = {} as Record<Who, string>;

async function createSession(who: Who, role: Role, email: string) {
  const user = await database.user.create({
    data: {
      email,
      passwordHash: "not-used",
      role,
      sellerCode: role === "SELLER" ? who : null,
    },
  });
  const token = randomBytes(32).toString("base64url");
  await database.session.create({
    data: {
      userId: user.id,
      tokenDigest: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  ids[who] = user.id;
  tokens[who] = token;
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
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
    }),
    logger: createLogger({ LOG_LEVEL: "info" }, destination),
  });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  logOutput = "";
  await database.$executeRaw`TRUNCATE triage_documents CASCADE`;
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
  const createdAt = options.createdAt ?? new Date();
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
        options.deleteAfter ?? new Date(Date.now() + 80 * 86_400_000),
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
    const expired = await triage("patricia", { deleteAfter: new Date() });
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

  it("lets a manager see what the manager sent and received (T09)", async () => {
    const ownDocument = await triage("manager");
    await forward("manager", {
      documentId: ownDocument,
      destination: "FINANCE",
    });

    const sent = await list("manager", "box=sent");

    expect(sent.body.items).toHaveLength(1);
    expect(sent.body.items[0].forwardedBy).toEqual({ role: "MANAGER" });
    expect((await list("manager", "box=received")).body.items).toEqual([]);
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

  it("answers 410 with no bytes at the deadline, forwarded before or not (T10)", async () => {
    const documentId = await triage("patricia");
    await forward("patricia", { documentId, destination: "FINANCE" });
    await database.$executeRaw`
      UPDATE document_forwards SET delete_after = now() - interval '1 second'
      WHERE triage_document_id = ${documentId}::uuid`;

    for (const who of ["patricia", "finance"] as const) {
      const response = await file(who, documentId);
      expect(response.status).toBe(410);
      expect(response.body.detail).toBe(
        "O arquivo foi apagado depois de 90 dias",
      );
    }
    const queue = await list("finance", "box=received");
    expect(queue.body.items[0].fileAvailable).toBe(false);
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
      UPDATE triage_documents SET delete_after = now() - interval '1 second'
      WHERE id = ${documentId}::uuid`;

    const response = await state("patricia", documentId);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      canForward: false,
      forward: { destination: "MANAGER", forwardedAt: expect.any(String) },
    });
  });
});
