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
import { createDocumentForwardsRepository } from "./document-triage.forwards.repository.js";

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

const at = new Date("2026-12-09T12:00:00.000Z");
const summary = "Comprovante de pagamento sintético.\nSem pedido associado.";

async function user(
  email: string,
  role: "SELLER" | "MANAGER" | "FINANCE" | "ADMIN",
) {
  return connected().user.create({
    data: {
      email,
      passwordHash: "synthetic-hash",
      role,
      sellerCode: role === "SELLER" ? email.slice(0, 8) : null,
    },
  });
}

async function triage(
  uploadedByUserId: string,
  options: {
    status?: "classified" | "unreadable" | "failed" | "processing";
    documentType?: "order" | "contract" | "other" | null;
    forwarding?: unknown;
    deleteAfter?: Date;
    createdAt?: Date;
  } = {},
) {
  const status = options.status ?? "classified";
  const documentType =
    options.documentType === undefined ? "other" : options.documentType;
  const createdAt = options.createdAt ?? new Date("2026-12-01T12:00:00.000Z");
  const id = crypto.randomUUID();
  const result = {
    id,
    fileName: "synthetic-receipt.pdf",
    createdAt: createdAt.toISOString(),
    status: status === "processing" ? "failed" : status,
    documentType,
    reason: "Documento sintético.",
    customer: null,
    customerOptions: [],
    observations: [],
    steps: [],
    ...(options.forwarding === undefined
      ? {}
      : { forwarding: options.forwarding }),
  };
  await connected().triageDocument.create({
    data: {
      id,
      uploadedByUserId,
      fileName: "synthetic-receipt.pdf",
      sizeBytes: 9,
      pageCount: 1,
      sha256: "0".repeat(64),
      content: new Uint8Array(Buffer.from("%PDF-1.7 synthetic")),
      status,
      documentType,
      ...(status === "processing" ? {} : { result }),
      createdAt,
      deleteAfter: options.deleteAfter ?? new Date("2027-03-01T12:00:00.000Z"),
    },
  });
  return id;
}

describe("forwarding an other document to a role", () => {
  let patricia: { id: string };
  let bruno: { id: string };
  let manager: { id: string };

  beforeEach(async () => {
    await connected().$executeRaw`TRUNCATE triage_documents, users CASCADE`;
    patricia = await user("patricia@example.test", "SELLER");
    bruno = await user("bruno@example.test", "SELLER");
    manager = await user("gerente@example.test", "MANAGER");
    await user("financeiro@example.test", "FINANCE");
  });

  const repository = () => createDocumentForwardsRepository(connected());

  it("keeps the role the sender had when forwarding, even after it changes", async () => {
    const documentId = await triage(patricia.id, {
      forwarding: { summary, suggestedDestination: "FINANCE" },
    });
    await repository().forward({
      documentId,
      destination: "FINANCE",
      sender: { id: patricia.id, role: "SELLER" },
      at,
    });
    await connected().user.update({
      where: { id: patricia.id },
      data: { role: "ADMIN", sellerCode: null },
    });

    const finance = await repository().list(
      { box: "received", role: "FINANCE" },
      1,
      at,
    );
    const sent = await repository().list(
      { box: "sent", senderId: patricia.id },
      1,
      at,
    );

    expect(finance.items.map((item) => item.forwardedBy)).toEqual([
      { role: "SELLER" },
    ]);
    expect(sent.items.map((item) => item.forwardedBy)).toEqual([
      { role: "SELLER" },
    ]);
  });

  it("records one forward with its sender, destination, time and summary (T05)", async () => {
    const documentId = await triage(patricia.id, {
      forwarding: { summary, suggestedDestination: "FINANCE" },
    });

    const outcome = await repository().forward({
      documentId,
      destination: "FINANCE",
      sender: { id: patricia.id, role: "SELLER" },
      at,
    });

    expect(outcome).toEqual({
      status: "created",
      forward: {
        documentId,
        destination: "FINANCE",
        summary,
        forwardedAt: at.toISOString(),
        forwardedBy: { role: "SELLER" },
      },
    });
    const finance = await repository().list(
      { box: "received", role: "FINANCE" },
      1,
      at,
    );
    expect(finance).toEqual({
      items: [
        {
          documentId,
          fileName: "synthetic-receipt.pdf",
          destination: "FINANCE",
          summary,
          forwardedAt: at.toISOString(),
          forwardedBy: { role: "SELLER" },
          fileAvailable: true,
        },
      ],
      page: 1,
      totalPages: 1,
    });
    const managerBox = await repository().list(
      { box: "received", role: "MANAGER" },
      1,
      at,
    );
    expect(managerBox.items).toEqual([]);
    const sent = await repository().list(
      { box: "sent", senderId: patricia.id },
      1,
      at,
    );
    expect(sent.items.map((item) => item.documentId)).toEqual([documentId]);
  });

  it("keeps one forward for a double click and refuses another destination (T06)", async () => {
    const documentId = await triage(patricia.id, {
      forwarding: { summary, suggestedDestination: "FINANCE" },
    });
    const confirm = (destination: "FINANCE" | "MANAGER") =>
      repository().forward({
        documentId,
        destination,
        sender: { id: patricia.id, role: "SELLER" },
        at,
      });

    const outcomes = await Promise.all([
      confirm("FINANCE"),
      confirm("FINANCE"),
    ]);

    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
      "created",
      "existing",
    ]);
    expect(await confirm("MANAGER")).toEqual({ status: "conflict" });
    const finance = await repository().list(
      { box: "received", role: "FINANCE" },
      1,
      at,
    );
    expect(finance.items).toHaveLength(1);
    expect(finance.items[0]?.destination).toBe("FINANCE");
  });

  it("forwards an older other triage without a summary (T11)", async () => {
    const documentId = await triage(patricia.id);

    const outcome = await repository().forward({
      documentId,
      destination: "MANAGER",
      sender: { id: patricia.id, role: "SELLER" },
      at,
    });

    expect(outcome).toMatchObject({
      status: "created",
      forward: { documentId, destination: "MANAGER", summary: null },
    });
  });

  it("lets a manager forward an own document and records the manager as sender", async () => {
    const documentId = await triage(manager.id, {
      forwarding: { summary, suggestedDestination: "FINANCE" },
    });

    const outcome = await repository().forward({
      documentId,
      destination: "FINANCE",
      sender: { id: manager.id, role: "MANAGER" },
      at,
    });

    expect(outcome).toMatchObject({
      status: "created",
      forward: { forwardedBy: { role: "MANAGER" } },
    });
  });

  it("answers not found for a foreign, missing, unfinished or expired document (T07)", async () => {
    const own = await triage(patricia.id);
    const expired = await triage(patricia.id, { deleteAfter: at });
    const unfinished = await triage(patricia.id, { status: "processing" });
    const forward = (documentId: string, senderId: string) =>
      repository().forward({
        documentId,
        destination: "FINANCE",
        sender: { id: senderId, role: "SELLER" },
        at,
      });

    expect(await forward(own, bruno.id)).toEqual({ status: "not-found" });
    expect(await forward(crypto.randomUUID(), patricia.id)).toEqual({
      status: "not-found",
    });
    expect(await forward(expired, patricia.id)).toEqual({
      status: "not-found",
    });
    expect(await forward(unfinished, patricia.id)).toEqual({
      status: "not-found",
    });
    // Guard: the own, current document is forwardable, so the refusals above
    // come from ownership and expiry, not from a broken fixture.
    expect(await forward(own, patricia.id)).toMatchObject({
      status: "created",
    });
  });

  it("answers not forwardable for an order, a contract, an unreadable or a failed triage (T07)", async () => {
    const cases = [
      await triage(patricia.id, { documentType: "order" }),
      await triage(patricia.id, { documentType: "contract" }),
      await triage(patricia.id, { status: "unreadable", documentType: null }),
      await triage(patricia.id, { status: "failed", documentType: null }),
    ];

    for (const documentId of cases) {
      expect(
        await repository().forward({
          documentId,
          destination: "FINANCE",
          sender: { id: patricia.id, role: "SELLER" },
          at,
        }),
      ).toEqual({ status: "not-forwardable" });
    }
    const finance = await repository().list(
      { box: "received", role: "FINANCE" },
      1,
      at,
    );
    expect(finance.items).toEqual([]);
  });
});

describe("the forward summary at the retention deadline (T10)", () => {
  const now = new Date("2027-03-08T03:00:00.000Z");
  const later = new Date(now.getTime() + 1);
  const suggestion = { summary, suggestedDestination: "FINANCE" };

  beforeEach(async () => {
    await connected().$executeRaw`TRUNCATE triage_documents, users CASCADE`;
  });

  const resultOf = async (documentId: string) =>
    (
      await connected().triageDocument.findUniqueOrThrow({
        where: { id: documentId },
      })
    ).result as { forwarding?: { summary: string | null } };

  it("clears the summary of the due forward only and keeps who, where and when", async () => {
    const patricia = await user("patricia@example.test", "SELLER");
    const due = await triage(patricia.id, {
      forwarding: suggestion,
      deleteAfter: now,
    });
    const notDue = await triage(patricia.id, {
      forwarding: suggestion,
      deleteAfter: later,
    });
    const forwards = createDocumentForwardsRepository(connected());
    for (const documentId of [due, notDue]) {
      await forwards.forward({
        documentId,
        destination: "FINANCE",
        sender: { id: patricia.id, role: "SELLER" },
        at: new Date("2026-12-09T12:00:00.000Z"),
      });
    }

    const cleared = await forwards.purgeExpiredSummaries(now);

    expect(cleared).toBe(1);
    const rows = await connected().documentForward.findMany({
      orderBy: { deleteAfter: "asc" },
    });
    expect(rows).toMatchObject([
      {
        triageDocumentId: due,
        summary: null,
        destination: "FINANCE",
        forwardedByUserId: patricia.id,
        forwardedAt: new Date("2026-12-09T12:00:00.000Z"),
      },
      { triageDocumentId: notDue, summary },
    ]);
    expect((await resultOf(due)).forwarding?.summary).toBeNull();
    expect((await resultOf(notDue)).forwarding?.summary).toBe(summary);
  });

  it("clears the summary of a due suggestion that was never forwarded", async () => {
    const patricia = await user("patricia@example.test", "SELLER");
    const due = await triage(patricia.id, {
      forwarding: suggestion,
      deleteAfter: now,
    });
    const withoutSummary = await triage(patricia.id, { deleteAfter: now });

    const cleared =
      await createDocumentForwardsRepository(connected()).purgeExpiredSummaries(
        now,
      );

    expect(cleared).toBe(0);
    expect((await resultOf(due)).forwarding).toEqual({
      summary: null,
      suggestedDestination: "FINANCE",
    });
    expect(await resultOf(withoutSummary)).not.toHaveProperty("forwarding");
  });

  it("does not restore a summary when classification finishes after the PDF purge", async () => {
    const patricia = await user("patricia@example.test", "SELLER");
    const documentId = await triage(patricia.id, {
      status: "processing",
      deleteAfter: now,
    });
    const documents = createDocumentTriageRepository(connected());
    await documents.purgeExpired(now);

    await documents.finishClassified(documentId, "other", null, {
      id: documentId,
      fileName: "synthetic-receipt.pdf",
      createdAt: "2026-12-01T12:00:00.000Z",
      status: "classified",
      documentType: "other",
      reason: "Documento sintético.",
      customer: null,
      customerOptions: [],
      observations: [],
      steps: [],
      forwarding: suggestion,
    });

    expect((await resultOf(documentId)).forwarding?.summary).toBeNull();
  });

  it("is repeatable and leaves the queue entry pointing at the purged file", async () => {
    const patricia = await user("patricia@example.test", "SELLER");
    const due = await triage(patricia.id, {
      forwarding: suggestion,
      deleteAfter: now,
    });
    const forwards = createDocumentForwardsRepository(connected());
    await forwards.forward({
      documentId: due,
      destination: "FINANCE",
      sender: { id: patricia.id, role: "SELLER" },
      at: new Date("2026-12-09T12:00:00.000Z"),
    });

    await forwards.purgeExpiredSummaries(now);
    const again = await forwards.purgeExpiredSummaries(now);
    await createDocumentTriageRepository(connected()).purgeExpired(now);

    expect(again).toBe(0);
    const queue = await forwards.list(
      { box: "received", role: "FINANCE" },
      1,
      now,
    );
    expect(queue.items).toMatchObject([
      {
        documentId: due,
        fileName: "apagado",
        summary: null,
        destination: "FINANCE",
        fileAvailable: false,
      },
    ]);
    expect(
      await forwards.file(due, { id: patricia.id, role: "SELLER" }, now),
    ).toEqual({
      purged: true,
    });
  });

  it("returns no summary after the deadline even before the purge runs", async () => {
    const patricia = await user("patricia@example.test", "SELLER");
    const due = await triage(patricia.id, {
      forwarding: suggestion,
      deleteAfter: now,
    });
    const notDue = await triage(patricia.id, {
      forwarding: suggestion,
      deleteAfter: later,
    });
    const forwards = createDocumentForwardsRepository(connected());
    for (const documentId of [due, notDue]) {
      await forwards.forward({
        documentId,
        destination: "FINANCE",
        sender: { id: patricia.id, role: "SELLER" },
        at: new Date("2026-12-09T12:00:00.000Z"),
      });
    }

    const boxes = [
      { box: "received", role: "FINANCE" },
      { box: "sent", senderId: patricia.id },
    ] as const;
    for (const box of boxes) {
      const items = (await forwards.list(box, 1, now)).items;
      const byId = new Map(items.map((item) => [item.documentId, item]));
      expect(byId.get(due)).toMatchObject({
        summary: null,
        fileName: "apagado",
        fileAvailable: false,
      });
      expect(byId.get(notDue)).toMatchObject({
        summary,
        fileAvailable: true,
      });
    }
    // Nothing was purged: the stored summary is still there for the purge.
    expect(
      (
        await connected().documentForward.findUniqueOrThrow({
          where: { triageDocumentId: due },
        })
      ).summary,
    ).toBe(summary);
  });
});
