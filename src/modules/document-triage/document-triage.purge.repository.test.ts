import { describe, expect, it, vi } from "vitest";

import type { Database } from "../../shared/database/create-database.js";
import { createDocumentTriageRepository } from "./document-triage.repository.js";

const now = new Date("2027-03-08T00:00:00.000Z");
interface Row {
  id: string;
  deleteAfter: Date;
  content: Uint8Array;
  fileName: string;
  result: Record<string, unknown> | null;
}

function fakeDatabase(initial: Row[], failOnUpdate = 0) {
  let rows = structuredClone(initial);
  let failed = false;
  const findMany = vi.fn();
  const updateMany = vi.fn();
  const transactionOptions = vi.fn();
  const database = {
    $transaction: async (
      operation: (transaction: unknown) => Promise<unknown>,
      options?: unknown,
    ) => {
      transactionOptions(options);
      const working = structuredClone(rows);
      let updates = 0;
      const transaction = {
        triageDocument: {
          findMany: (query: {
            where: { deleteAfter: { lte: Date }; content: { not: Uint8Array } };
            take: number;
          }) => {
            findMany(query);
            return Promise.resolve(
              working
                .filter(
                  (row) =>
                    row.deleteAfter <= query.where.deleteAfter.lte &&
                    row.content.length > 0,
                )
                .sort(
                  (left, right) =>
                    left.deleteAfter.getTime() - right.deleteAfter.getTime() ||
                    left.id.localeCompare(right.id),
                )
                .slice(0, query.take),
            );
          },
          updateMany: (query: {
            where: {
              id: string;
              deleteAfter: { lte: Date };
              content: { not: Uint8Array };
            };
            data: {
              content: Uint8Array;
              fileName: string;
              result?: Record<string, unknown>;
            };
          }) => {
            updateMany(query);
            updates += 1;
            if (updates === failOnUpdate && !failed) {
              failed = true;
              throw new Error("synthetic storage failure");
            }
            const row = working.find(
              (candidate) =>
                candidate.id === query.where.id &&
                candidate.deleteAfter <= query.where.deleteAfter.lte &&
                candidate.content.length > 0,
            );
            if (!row) return Promise.resolve({ count: 0 });
            row.content = query.data.content;
            row.fileName = query.data.fileName;
            if (query.data.result) row.result = query.data.result;
            return Promise.resolve({ count: 1 });
          },
        },
      };
      const outcome = await operation(transaction);
      rows = working;
      return outcome;
    },
  } as unknown as Database;
  return {
    database,
    rows: () => rows,
    findMany,
    updateMany,
    transactionOptions,
  };
}

describe("expired triage PDF purge", () => {
  const due: Row = {
    id: "00000000-0000-4000-8000-000000000001",
    deleteAfter: now,
    content: Buffer.from("private pdf"),
    fileName: "private-name.pdf",
    result: {
      fileName: "private-name.pdf",
      status: "classified",
      steps: [{ kind: "reading" }],
    },
  };
  const future: Row = {
    ...due,
    id: "00000000-0000-4000-8000-000000000002",
    deleteAfter: new Date(now.getTime() + 1),
  };

  it("purges only due bytes and name while preserving the row and result, then counts zero", async () => {
    const fake = fakeDatabase([due, future]);
    const repository = createDocumentTriageRepository(fake.database);

    expect(await repository.purgeExpired(now)).toBe(1);
    expect(fake.rows()).toHaveLength(2);
    expect(fake.rows()[0]).toMatchObject({
      fileName: "apagado",
      result: {
        fileName: "apagado",
        status: "classified",
        steps: [{ kind: "reading" }],
      },
    });
    expect(fake.rows()[0]?.content).toHaveLength(0);
    expect(fake.rows()[1]).toMatchObject({ fileName: "private-name.pdf" });
    expect(fake.rows()[1]?.content).toHaveLength(
      Buffer.from("private pdf").length,
    );
    expect(await repository.purgeExpired(now)).toBe(0);
    expect(fake.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deleteAfter: { lte: now } }),
        take: expect.any(Number),
      }),
    );
  });

  it("replaces the PDF-read CNPJ observation and the AI reason (S3-43-A2)", async () => {
    const unmatched =
      "O CNPJ 00.000.000/0001-00 impresso no documento não corresponde a nenhum cliente que você pode consultar. Confira antes de escolher.";
    const ignored = "Instruções dentro do PDF foram ignoradas.";
    const classified: Row = {
      ...due,
      result: {
        ...due.result,
        reason: "Synthetic AI reason quoting the PDF",
        observations: [ignored, unmatched],
      },
    };
    const unreadable: Row = {
      ...due,
      id: "00000000-0000-4000-8000-000000000004",
      result: {
        ...due.result,
        status: "unreadable",
        reason: "Não foi possível ler este arquivo",
        observations: [],
      },
    };
    const fake = fakeDatabase([classified, unreadable]);
    const repository = createDocumentTriageRepository(fake.database);

    expect(await repository.purgeExpired(now)).toBe(2);

    const [purgedClassified, purgedUnreadable] = fake.rows();
    expect(purgedClassified?.result).toEqual({
      ...classified.result,
      fileName: "apagado",
      reason: "Motivo apagado",
      observations: [ignored, "CNPJ apagado"],
    });
    expect(JSON.stringify(purgedClassified?.result)).not.toContain(
      "00.000.000/0001-00",
    );
    expect(purgedUnreadable?.result).toEqual({
      ...unreadable.result,
      fileName: "apagado",
    });
  });

  it("bounds each batch transaction with an explicit timeout", async () => {
    const fake = fakeDatabase([due]);
    const repository = createDocumentTriageRepository(fake.database);

    await repository.purgeExpired(now);

    expect(fake.transactionOptions).toHaveBeenCalledWith(
      expect.objectContaining({ timeout: 60_000 }),
    );
  });

  const dueRows = (total: number): Row[] =>
    Array.from({ length: total }, (_, index) => ({
      ...due,
      id: `00000000-0000-4000-9000-${String(index).padStart(12, "0")}`,
    }));

  it("keeps purging past the first batch of 100 until no due PDF is left", async () => {
    const fake = fakeDatabase(dueRows(101));
    const repository = createDocumentTriageRepository(fake.database);

    expect(await repository.purgeExpired(now)).toBe(101);
    expect(fake.findMany).toHaveBeenCalledTimes(2);
    expect(fake.rows().every((row) => row.fileName === "apagado")).toBe(true);
    expect(await repository.purgeExpired(now)).toBe(0);
  });

  it("stops after an empty batch when exactly 100 PDFs are due", async () => {
    const fake = fakeDatabase(dueRows(100));
    const repository = createDocumentTriageRepository(fake.database);

    expect(await repository.purgeExpired(now)).toBe(100);
    expect(fake.findMany).toHaveBeenCalledTimes(2);
  });

  it("rolls back a failing batch so a later invocation can retry", async () => {
    const secondDue = { ...due, id: "00000000-0000-4000-8000-000000000003" };
    const fake = fakeDatabase([due, secondDue], 2);
    const repository = createDocumentTriageRepository(fake.database);

    await expect(repository.purgeExpired(now)).rejects.toThrow();
    expect(fake.rows().map((row) => row.fileName)).toEqual([
      "private-name.pdf",
      "private-name.pdf",
    ]);
    expect(await repository.purgeExpired(now)).toBe(2);
    expect(fake.rows().map((row) => row.fileName)).toEqual([
      "apagado",
      "apagado",
    ]);
  });
});
