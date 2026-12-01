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
});
