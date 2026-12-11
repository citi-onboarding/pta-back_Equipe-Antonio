import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import { createDocumentTriageRepository } from "./document-triage.repository.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function connected(): Database {
  if (!database) throw new Error("Test database did not start.");
  return database;
}

describe("triage document migration and scoped storage", () => {
  beforeEach(async () => {
    await connected().$executeRaw`TRUNCATE triage_documents, users CASCADE`;
  });

  it("stores bytes and expiry while hiding an unfinished row", async () => {
    const user = await connected().user.create({
      data: {
        email: "triage-integration@example.test",
        passwordHash: "synthetic-hash",
        role: "SELLER",
        sellerCode: "SELL-1",
      },
    });
    const repository = createDocumentTriageRepository(connected());
    const at = new Date("2026-12-01T12:00:00.000Z");
    const content = Buffer.from("%PDF-1.7\nsynthetic integration bytes");
    const upload = { content, fileName: "synthetic.pdf", pageCount: 1 };

    const unreadable = await repository.saveUnreadable(upload, user.id, at);
    const processing = await repository.begin(upload, user.id, at);
    const row = await connected().triageDocument.findUniqueOrThrow({
      where: { id: unreadable.id },
    });

    expect(processing.id).not.toBe(unreadable.id);
    expect(Buffer.from(row.content)).toEqual(content);
    expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(row.deleteAfter.getTime() - row.createdAt.getTime()).toBe(
      90 * 24 * 60 * 60 * 1_000,
    );
    const scope = { id: user.id, role: "SELLER" as const };
    const visible = await repository.list(scope, 1, at);
    expect(visible.items.map((item) => item.id)).toEqual([unreadable.id]);
    expect(visible.totalPages).toBe(1);
    expect(await repository.detail(scope, processing.id, at)).toBeNull();
    expect(await repository.file(scope, processing.id, at)).toBeNull();
    const justBeforeExpiry = new Date(row.deleteAfter.getTime() - 1);
    expect(
      (await repository.list(scope, 1, justBeforeExpiry)).items,
    ).toHaveLength(1);
    expect(
      await repository.detail(scope, unreadable.id, justBeforeExpiry),
    ).toMatchObject({
      id: unreadable.id,
      status: "unreadable",
    });
    expect(
      await repository.file(scope, unreadable.id, justBeforeExpiry),
    ).toMatchObject({
      content,
      fileName: "synthetic.pdf",
    });
    const expired = await repository.list(
      scope,
      1,
      new Date(at.getTime() + 90 * 24 * 60 * 60 * 1_000),
    );
    expect(expired.items).toEqual([]);
    expect(expired.totalPages).toBe(0);
  });

  it("purges only due PDF bytes while retaining triage results and AI costs", async () => {
    const user = await connected().user.create({
      data: {
        email: "purge-integration@example.test",
        passwordHash: "synthetic-hash",
        role: "SELLER",
        sellerCode: "SELL-1",
      },
    });
    const repository = createDocumentTriageRepository(connected());
    const at = new Date("2026-12-01T12:00:00.000Z");
    const due = await repository.saveUnreadable(
      {
        content: Buffer.from("%PDF due"),
        fileName: "private-due.pdf",
        pageCount: 1,
      },
      user.id,
      at,
    );
    const future = await repository.saveUnreadable(
      {
        content: Buffer.from("%PDF future"),
        fileName: "private-future.pdf",
        pageCount: 1,
      },
      user.id,
      new Date(at.getTime() + 1),
    );
    const result = {
      id: due.id,
      fileName: "private-due.pdf",
      createdAt: at.toISOString(),
      status: "unreadable",
      documentType: null,
      reason: "Não foi possível ler este arquivo",
      customer: null,
      customerOptions: [],
      observations: [],
      steps: [{ kind: "reading", summary: "Analysis started." }],
    };
    await connected().triageDocument.update({
      where: { id: due.id },
      data: { result },
    });
    const run = await connected().agentRun.create({
      data: {
        userId: user.id,
        documentId: due.id,
        purpose: "document_triage",
        status: "completed",
        estimatedCostMicros: 123n,
      },
    });
    const deadline = new Date(at.getTime() + 90 * 24 * 60 * 60 * 1_000);

    expect(await repository.purgeExpired(deadline)).toBe(1);
    expect(await repository.purgeExpired(deadline)).toBe(0);
    const stored = await connected().triageDocument.findMany({
      orderBy: { createdAt: "asc" },
    });
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({
      id: due.id,
      fileName: "apagado",
      result: { ...result, fileName: "apagado" },
    });
    expect(stored[0]?.content).toHaveLength(0);
    expect(stored[1]).toMatchObject({
      id: future.id,
      fileName: "private-future.pdf",
    });
    expect(stored[1]?.content.length).toBeGreaterThan(0);
    expect(
      await connected().agentRun.findUniqueOrThrow({ where: { id: run.id } }),
    ).toMatchObject({
      documentId: due.id,
      estimatedCostMicros: 123n,
    });
    const scope = { id: user.id, role: "SELLER" as const };
    expect((await repository.list(scope, 1, deadline)).items).toMatchObject([
      { id: future.id, fileName: "private-future.pdf" },
      { id: due.id, fileName: "apagado" },
    ]);
    expect(await repository.detail(scope, due.id, deadline)).toMatchObject({
      fileName: "apagado",
      steps: result.steps,
    });
    expect(await repository.file(scope, due.id, deadline)).toEqual({
      purged: true,
    });
  });

  it("does not restore a private filename when analysis completes after purge", async () => {
    const user = await connected().user.create({
      data: {
        email: "late-purge-integration@example.test",
        passwordHash: "synthetic-hash",
        role: "SELLER",
      },
    });
    const repository = createDocumentTriageRepository(connected());
    const at = new Date("2026-12-01T12:00:00.000Z");
    const saved = await repository.begin(
      {
        content: Buffer.from("%PDF late"),
        fileName: "private-late.pdf",
        pageCount: 1,
      },
      user.id,
      at,
    );
    const deadline = new Date(at.getTime() + 90 * 24 * 60 * 60 * 1_000);
    expect(await repository.purgeExpired(deadline)).toBe(1);

    await repository.finishClassified(saved.id, "order", null, {
      fileName: "private-late.pdf",
      status: "classified",
      reason: "Synthetic AI reason quoting the PDF",
      observations: [
        "O CNPJ 00.000.000/0001-00 impresso no documento não corresponde a nenhum cliente que você pode consultar. Confira antes de escolher.",
      ],
      steps: [{ kind: "reading", summary: "Finished later." }],
    });
    const row = await connected().triageDocument.findUniqueOrThrow({
      where: { id: saved.id },
    });
    expect(row.fileName).toBe("apagado");
    expect(row.content).toHaveLength(0);
    expect(row.result).toEqual({
      fileName: "apagado",
      status: "classified",
      reason: "Motivo apagado",
      observations: ["CNPJ apagado"],
      steps: [{ kind: "reading", summary: "Finished later." }],
    });
  });

  it("counts a due PDF once across overlapping purge calls", async () => {
    const user = await connected().user.create({
      data: {
        email: "parallel-purge-integration@example.test",
        passwordHash: "synthetic-hash",
        role: "SELLER",
      },
    });
    const repository = createDocumentTriageRepository(connected());
    const at = new Date("2026-12-01T12:00:00.000Z");
    const saved = await repository.saveUnreadable(
      {
        content: Buffer.from("%PDF parallel"),
        fileName: "private-parallel.pdf",
        pageCount: 1,
      },
      user.id,
      at,
    );
    const deadline = new Date(at.getTime() + 90 * 24 * 60 * 60 * 1_000);
    const counts = await Promise.all([
      repository.purgeExpired(deadline),
      repository.purgeExpired(deadline),
    ]);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(
      await connected().triageDocument.findUniqueOrThrow({
        where: { id: saved.id },
      }),
    ).toMatchObject({
      fileName: "apagado",
      content: new Uint8Array(0),
    });
  });
});
