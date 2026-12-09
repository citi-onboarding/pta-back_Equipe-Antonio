import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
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
