import { Writable } from "node:stream";

import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { createLogger } from "../shared/logging/logger.js";
import { createApp } from "./create-app.js";

const sellerId = "00000000-0000-4000-8000-000000000001";
const documentId = "00000000-0000-4000-8000-000000000002";
const sessionToken = "a".repeat(43);
const content = Buffer.from("%PDF-1.7\nsynthetic test content");
const createdAt = new Date("2026-12-01T12:00:00.000Z");
const unreadableRow = {
  id: documentId,
  uploadedByUserId: sellerId,
  fileName: "synthetic.pdf",
  createdAt,
  deleteAfter: new Date("2099-01-01T00:00:00.000Z"),
  status: "unreadable",
  documentType: null,
  result: null,
  content,
};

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

function signedInDatabase(
  role: "SELLER" | "MANAGER" | "FINANCE" | "ADMIN" = "SELLER",
  rows: (Omit<typeof unreadableRow, "result"> & { result: unknown })[] = [
    unreadableRow,
  ],
) {
  const transaction = {
    session: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({
        user: { id: sellerId, email: "reader@example.test", role },
      }),
    },
  };
  const matching = (where: {
    id?: string;
    uploadedByUserId?: string;
    status?: { in: string[] };
    deleteAfter?: { gt: Date };
    OR?: [{ deleteAfter: { gt: Date } }, { content: Uint8Array }];
  }) =>
    rows.filter(
      (row) =>
        (where.id === undefined || row.id === where.id) &&
        (where.uploadedByUserId === undefined ||
          row.uploadedByUserId === where.uploadedByUserId) &&
        (where.status === undefined || where.status.in.includes(row.status)) &&
        (where.deleteAfter === undefined ||
          row.deleteAfter > where.deleteAfter.gt) &&
        (where.OR === undefined ||
          row.deleteAfter > where.OR[0].deleteAfter.gt ||
          row.content.length === 0),
    );
  const findMany = vi.fn(({ where, skip, take }) =>
    Promise.resolve(
      matching(where)
        .sort(
          (left, right) =>
            right.createdAt.getTime() - left.createdAt.getTime() ||
            right.id.localeCompare(left.id),
        )
        .slice(skip, skip + take),
    ),
  );
  const count = vi.fn(({ where }) => Promise.resolve(matching(where).length));
  const findFirst = vi.fn(({ where }) =>
    Promise.resolve(matching(where)[0] ?? null),
  );
  const database = {
    $transaction: vi.fn((run: (client: typeof transaction) => unknown) =>
      Promise.resolve(run(transaction)),
    ),
    triageDocument: { findMany, count, findFirst },
  } as unknown as Database;
  return { database, findMany, count, findFirst };
}

describe("authorized triage reads", () => {
  it("mounts the purge endpoint before session authentication", async () => {
    const { database } = signedInDatabase();
    const purge = vi.fn().mockResolvedValue(3);
    const app = createApp({
      database,
      environment: {
        ...environment,
        SYNC_CRON_SECRET: "scheduler-test-secret",
      },
      documentTriage: { purge },
    });

    const response = await request(app)
      .post("/api/v1/document-triage/purge-expired")
      .set("X-Sync-Secret", "scheduler-test-secret");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ purged: 3 });
    expect(purge).toHaveBeenCalledOnce();
  });

  it.each(["ADMIN", "MANAGER"] as const)(
    "refuses a %s session without the scheduler secret on the purge endpoint",
    async (role) => {
      const { database } = signedInDatabase(role);
      const purge = vi.fn().mockResolvedValue(3);
      const app = createApp({
        database,
        environment: {
          ...environment,
          SYNC_CRON_SECRET: "scheduler-test-secret",
        },
        documentTriage: { purge },
      });

      const response = await request(app)
        .post("/api/v1/document-triage/purge-expired")
        .set("Authorization", `Bearer ${sessionToken}`);

      expect(response.status).toBe(401);
      expect(purge).not.toHaveBeenCalled();
    },
  );

  it("keeps a purged triage and its steps visible but returns 410 for the file", async () => {
    const result = {
      id: documentId,
      fileName: "private-original.pdf",
      createdAt: createdAt.toISOString(),
      status: "failed",
      documentType: null,
      reason: null,
      customer: null,
      customerOptions: [],
      observations: ["reviewed"],
      steps: [{ kind: "reading", summary: "Analysis started." }],
    };
    const { database } = signedInDatabase("SELLER", [
      {
        ...unreadableRow,
        deleteAfter: new Date("2026-12-02T00:00:00.000Z"),
        fileName: "apagado",
        content: Buffer.alloc(0),
        status: "failed",
        result,
      },
    ]);
    const app = createApp({ database, environment });
    const auth = { Authorization: `Bearer ${sessionToken}` };

    const list = await request(app).get("/api/v1/document-triage").set(auth);
    const detail = await request(app)
      .get(`/api/v1/document-triage/${documentId}`)
      .set(auth);
    const file = await request(app)
      .get(`/api/v1/document-triage/${documentId}/file`)
      .set(auth);

    expect(list.status).toBe(200);
    expect(list.body.items).toMatchObject([
      { id: documentId, fileName: "apagado" },
    ]);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      fileName: "apagado",
      observations: result.observations,
      steps: result.steps,
    });
    expect(file.status).toBe(410);
    expect(file.type).toBe("application/problem+json");
    expect(file.body.detail).toBe("O arquivo foi apagado depois de 90 dias");
  });

  it("lists only terminal records in the seller's scope", async () => {
    const { database, findMany, count } = signedInDatabase();

    const response = await request(createApp({ database, environment }))
      .get("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      items: [
        {
          id: documentId,
          fileName: "synthetic.pdf",
          createdAt: createdAt.toISOString(),
          status: "unreadable",
          documentType: null,
          customer: null,
        },
      ],
      page: 1,
      totalPages: 1,
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          uploadedByUserId: sellerId,
          status: { in: ["classified", "unreadable", "failed"] },
          OR: expect.any(Array),
        }),
        take: 20,
        skip: 0,
      }),
    );
    expect(count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ uploadedByUserId: sellerId }),
      }),
    );
  });

  it("never asks the database for the PDF bytes in the list or in the detail", async () => {
    const { database, findMany, findFirst } = signedInDatabase();
    const app = createApp({ database, environment });

    await request(app)
      .get("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`);
    await request(app)
      .get(`/api/v1/document-triage/${documentId}`)
      .set("Authorization", `Bearer ${sessionToken}`);

    type Query = { select?: Record<string, unknown> } | undefined;
    const listSelect = (findMany.mock.calls[0]?.[0] as Query)?.select;
    const detailSelect = (findFirst.mock.calls[0]?.[0] as Query)?.select;
    // Without a `select`, the database would return every column, the bytes
    // included, so the explicit list of columns is the protection.
    expect(listSelect).toBeDefined();
    expect(detailSelect).toBeDefined();
    expect(listSelect).not.toHaveProperty("content");
    expect(detailSelect).not.toHaveProperty("content");
  });

  it("paginates 21 records in descending creation and ID order", async () => {
    const rows = Array.from({ length: 21 }, (_, index) => ({
      ...unreadableRow,
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      createdAt: new Date(createdAt.getTime() + Math.floor(index / 2) * 1_000),
    }));
    const { database, findMany } = signedInDatabase("SELLER", rows);
    const app = createApp({ database, environment });
    const getPage = (page?: number) =>
      request(app)
        .get(`/api/v1/document-triage${page ? `?page=${page}` : ""}`)
        .set("Authorization", `Bearer ${sessionToken}`);

    const first = await getPage();
    const second = await getPage(2);
    const beyond = await getPage(3);

    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ page: 1, totalPages: 2 });
    expect(first.body.items).toHaveLength(20);
    expect(first.body.items[0].id).toBe(rows[20]?.id);
    expect(first.body.items[19].id).toBe(rows[1]?.id);
    expect(second.body).toMatchObject({ page: 2, totalPages: 2 });
    expect(second.body.items.map((item: { id: string }) => item.id)).toEqual([
      rows[0]?.id,
    ]);
    expect(beyond.body).toEqual({ items: [], page: 3, totalPages: 2 });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: 20,
        take: 20,
      }),
    );
  });

  it.each(["0", "1.5", "abc"])("rejects invalid page %s", async (page) => {
    const { database, count, findMany } = signedInDatabase();
    const response = await request(createApp({ database, environment }))
      .get(`/api/v1/document-triage?page=${page}`)
      .set("Authorization", `Bearer ${sessionToken}`);

    expect(response.status).toBe(400);
    expect(response.type).toBe("application/problem+json");
    expect(count).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });

  it("returns the unreadable result to its uploader", async () => {
    const { database, findFirst } = signedInDatabase();

    const response = await request(createApp({ database, environment }))
      .get(`/api/v1/document-triage/${documentId}`)
      .set("Authorization", `Bearer ${sessionToken}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      id: documentId,
      status: "unreadable",
      reason: "Não foi possível ler este arquivo",
      customer: null,
      steps: [],
    });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: documentId,
          uploadedByUserId: sellerId,
          status: { in: ["classified", "unreadable", "failed"] },
        }),
      }),
    );
  });

  it("returns only the stored safe steps of a failed analysis", async () => {
    const safeResult = {
      id: documentId,
      fileName: "synthetic.pdf",
      createdAt: createdAt.toISOString(),
      status: "failed",
      documentType: null,
      reason: null,
      customer: null,
      customerOptions: [],
      observations: [],
      steps: [
        { kind: "reading", summary: "Leitura iniciada." },
        { kind: "failure", summary: "Análise interrompida." },
      ],
    };
    const { database } = signedInDatabase("SELLER", [
      { ...unreadableRow, status: "failed", result: safeResult },
    ]);
    const response = await request(createApp({ database, environment }))
      .get(`/api/v1/document-triage/${documentId}`)
      .set("Authorization", `Bearer ${sessionToken}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(safeResult);
  });

  it("reports a storage read failure with a fixed code and no private detail", async () => {
    const { database, findFirst } = signedInDatabase();
    findFirst.mockRejectedValue(new Error("PRIVATE_DB_SENTINEL"));
    let logOutput = "";
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        logOutput += chunk.toString();
        callback();
      },
    });
    const logger = createLogger({ LOG_LEVEL: "warn" }, destination);
    const response = await request(createApp({ database, environment, logger }))
      .get(
        `/api/v1/document-triage/${documentId}?secret=PRIVATE_QUERY_SENTINEL`,
      )
      .set("Authorization", `Bearer ${sessionToken}`);
    expect(response.status).toBe(500);
    expect(logOutput).toContain('"code":"TRIAGE_STORAGE_FAILED"');
    expect(logOutput).toContain('"durationMs":');
    expect(logOutput).not.toContain('"err":');
    expect(logOutput).not.toContain('"stack":');
    for (const secret of ["PRIVATE_DB_SENTINEL", "PRIVATE_QUERY_SENTINEL"]) {
      expect(logOutput).not.toContain(secret);
      expect(JSON.stringify(response.body)).not.toContain(secret);
    }
  });

  it("reports malformed stored terminal JSON with the same safe code", async () => {
    const { database } = signedInDatabase("SELLER", [
      { ...unreadableRow, result: { private: "PRIVATE_RESULT_SENTINEL" } },
    ]);
    let logOutput = "";
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        logOutput += chunk.toString();
        callback();
      },
    });
    const logger = createLogger({ LOG_LEVEL: "warn" }, destination);
    const response = await request(createApp({ database, environment, logger }))
      .get(`/api/v1/document-triage/${documentId}`)
      .set("Authorization", `Bearer ${sessionToken}`);
    expect(response.status).toBe(500);
    expect(logOutput).toContain('"code":"TRIAGE_STORAGE_FAILED"');
    expect(logOutput).not.toContain('"err":');
    expect(logOutput).not.toContain('"stack":');
    expect(logOutput).not.toContain("PRIVATE_RESULT_SENTINEL");
    expect(JSON.stringify(response.body)).not.toContain(
      "PRIVATE_RESULT_SENTINEL",
    );
  });

  it("does not echo an invalid document ID in the error or request log", async () => {
    const { database } = signedInDatabase();
    let logOutput = "";
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        logOutput += chunk.toString();
        callback();
      },
    });
    const logger = createLogger({ LOG_LEVEL: "info" }, destination);
    const response = await request(createApp({ database, environment, logger }))
      .get("/api/v1/document-triage/PRIVATE_ID_SENTINEL")
      .set("Authorization", `Bearer ${sessionToken}`);
    expect(response.status).toBe(400);
    expect(logOutput).not.toContain("PRIVATE_ID_SENTINEL");
    expect(JSON.stringify(response.body)).not.toContain("PRIVATE_ID_SENTINEL");
  });

  it("downloads the original PDF as a safe attachment", async () => {
    const { database, findFirst } = signedInDatabase();

    const response = await request(createApp({ database, environment }))
      .get(`/api/v1/document-triage/${documentId}/file`)
      .set("Authorization", `Bearer ${sessionToken}`);

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^application\/pdf/);
    expect(response.headers["content-disposition"]).toContain(
      'attachment; filename="synthetic.pdf"',
    );
    expect(Buffer.from(response.body)).toEqual(content);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: documentId,
          uploadedByUserId: sellerId,
          status: { in: ["classified", "unreadable", "failed"] },
        }),
        select: { content: true, fileName: true },
      }),
    );
  });

  it("downloads a PDF whose submitted filename contains header-unsafe Unicode", async () => {
    const { database } = signedInDatabase("SELLER", [
      { ...unreadableRow, fileName: "fatura-📄.pdf" },
    ]);

    const response = await request(createApp({ database, environment }))
      .get(`/api/v1/document-triage/${documentId}/file`)
      .set("Authorization", `Bearer ${sessionToken}`);

    expect(response.status).toBe(200);
    expect(response.headers["content-disposition"]).toBe(
      "attachment; filename=\"fatura-_.pdf\"; filename*=UTF-8''fatura-%F0%9F%93%84.pdf",
    );
    expect(Buffer.from(response.body)).toEqual(content);
  });

  it("hides an orphaned processing row from all reads", async () => {
    const { database } = signedInDatabase("SELLER", [
      { ...unreadableRow, status: "processing" },
    ]);
    const app = createApp({ database, environment });

    const listing = await request(app)
      .get("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`);
    const detail = await request(app)
      .get(`/api/v1/document-triage/${documentId}`)
      .set("Authorization", `Bearer ${sessionToken}`);
    const file = await request(app)
      .get(`/api/v1/document-triage/${documentId}/file`)
      .set("Authorization", `Bearer ${sessionToken}`);

    expect(listing.body).toEqual({ items: [], page: 1, totalPages: 0 });
    expect(detail.status).toBe(404);
    expect(file.status).toBe(404);
  });

  it("hides another seller's record while allowing a manager", async () => {
    const other = {
      ...unreadableRow,
      uploadedByUserId: "00000000-0000-4000-8000-000000000003",
    };
    const seller = createApp({
      database: signedInDatabase("SELLER", [other]).database,
      environment,
    });
    const manager = createApp({
      database: signedInDatabase("MANAGER", [other]).database,
      environment,
    });

    const sellerList = await request(seller)
      .get("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`);
    const sellerDetail = await request(seller)
      .get(`/api/v1/document-triage/${documentId}`)
      .set("Authorization", `Bearer ${sessionToken}`);
    const sellerFile = await request(seller)
      .get(`/api/v1/document-triage/${documentId}/file`)
      .set("Authorization", `Bearer ${sessionToken}`);
    const managerDetail = await request(manager)
      .get(`/api/v1/document-triage/${documentId}`)
      .set("Authorization", `Bearer ${sessionToken}`);

    expect(sellerList.body.items).toEqual([]);
    expect(sellerDetail.status).toBe(404);
    expect(sellerFile.status).toBe(404);
    expect(managerDetail.status).toBe(200);
  });

  it("returns 404 for a missing detail and file ID", async () => {
    const { database } = signedInDatabase("SELLER", []);
    const app = createApp({ database, environment });
    for (const path of [
      `/api/v1/document-triage/${documentId}`,
      `/api/v1/document-triage/${documentId}/file`,
    ]) {
      const response = await request(app)
        .get(path)
        .set("Authorization", `Bearer ${sessionToken}`);
      expect(response.status).toBe(404);
      expect(response.type).toBe("application/problem+json");
    }
  });

  it("requires a session on all four operations", async () => {
    const { database, count, findMany, findFirst } = signedInDatabase();
    const app = createApp({ database, environment });
    for (const path of [
      "/api/v1/document-triage",
      `/api/v1/document-triage/${documentId}`,
      `/api/v1/document-triage/${documentId}/file`,
    ]) {
      const response = await request(app).get(path);
      expect(response.status).toBe(401);
    }
    const upload = await request(app).post("/api/v1/document-triage");
    expect(upload.status).toBe(401);
    expect(count).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("hides a record at its deletion deadline", async () => {
    const { database } = signedInDatabase("SELLER", [
      { ...unreadableRow, deleteAfter: new Date("2020-01-01T00:00:00Z") },
    ]);
    const app = createApp({ database, environment });

    const listing = await request(app)
      .get("/api/v1/document-triage")
      .set("Authorization", `Bearer ${sessionToken}`);
    const detail = await request(app)
      .get(`/api/v1/document-triage/${documentId}`)
      .set("Authorization", `Bearer ${sessionToken}`);
    const file = await request(app)
      .get(`/api/v1/document-triage/${documentId}/file`)
      .set("Authorization", `Bearer ${sessionToken}`);

    expect(listing.body).toEqual({ items: [], page: 1, totalPages: 0 });
    expect(detail.status).toBe(404);
    expect(file.status).toBe(404);
  });

  it.each(["FINANCE", "ADMIN"] as const)(
    "forbids the %s role on every read route",
    async (role) => {
      const app = createApp({
        database: signedInDatabase(role).database,
        environment,
      });
      for (const path of [
        "/api/v1/document-triage",
        `/api/v1/document-triage/${documentId}`,
        `/api/v1/document-triage/${documentId}/file`,
      ]) {
        const response = await request(app)
          .get(path)
          .set("Authorization", `Bearer ${sessionToken}`);
        expect(response.status).toBe(403);
      }
    },
  );
});
