import { describe, expect, it, vi } from "vitest";

import type { Database } from "../../shared/database/create-database.js";
import { createOrderImportRepository } from "./document-triage.order-imports.repository.js";

const now = new Date("2027-03-08T12:00:00.000Z");

const storedRow = {
  orderId: "00000000-0000-4000-8000-000000000010",
  triageDocumentId: "00000000-0000-4000-8000-000000000020",
  lineNumber: 1,
  printedText: "2 un disjuntor",
  productCode: "P00001",
  quantity: 2,
  unit: "un",
  printedUnitPriceCents: 4100,
  status: "matched",
  decision: null,
  decidedProductCode: null,
};

describe("order import repository unit rules", () => {
  it("skips the document lookup when an order has no imported lines", async () => {
    const findDocuments = vi.fn();
    const database = {
      orderImportLine: { findMany: vi.fn().mockResolvedValue([]) },
      triageDocument: { findMany: findDocuments },
    } as unknown as Database;

    await expect(
      createOrderImportRepository(database).lines(storedRow.orderId, now),
    ).resolves.toEqual([]);
    expect(findDocuments).not.toHaveBeenCalled();
  });

  it("keeps printedText only while the source triage document is unexpired and stored text is non-null", async () => {
    const alreadyClearedRow = {
      ...storedRow,
      lineNumber: 2,
      printedText: null,
    };
    const findDocuments = vi
      .fn()
      .mockResolvedValueOnce([{ id: storedRow.triageDocumentId }])
      .mockResolvedValueOnce([]);
    const database = {
      orderImportLine: {
        findMany: vi.fn().mockResolvedValue([storedRow, alreadyClearedRow]),
      },
      triageDocument: { findMany: findDocuments },
    } as unknown as Database;
    const repository = createOrderImportRepository(database);

    const active = await repository.lines(storedRow.orderId, now);
    const expired = await repository.lines(storedRow.orderId, now);

    expect(findDocuments).toHaveBeenCalledWith({
      where: {
        id: { in: [storedRow.triageDocumentId] },
        deleteAfter: { gt: now },
      },
      select: { id: true },
    });
    expect(active).toEqual([
      {
        lineNumber: 1,
        printedText: "2 un disjuntor",
        productCode: "P00001",
        quantity: 2,
        unit: "un",
        printedUnitPriceCents: 4100,
        status: "matched",
        decision: null,
        decidedProductCode: null,
      },
      {
        lineNumber: 2,
        printedText: null,
        productCode: "P00001",
        quantity: 2,
        unit: "un",
        printedUnitPriceCents: 4100,
        status: "matched",
        decision: null,
        decidedProductCode: null,
      },
    ]);
    expect(expired).toEqual([
      {
        lineNumber: 1,
        printedText: null,
        productCode: "P00001",
        quantity: 2,
        unit: "un",
        printedUnitPriceCents: 4100,
        status: "matched",
        decision: null,
        decidedProductCode: null,
      },
      {
        lineNumber: 2,
        printedText: null,
        productCode: "P00001",
        quantity: 2,
        unit: "un",
        printedUnitPriceCents: 4100,
        status: "matched",
        decision: null,
        decidedProductCode: null,
      },
    ]);
  });

  it("purges expired printed text through parameterized SQL and wraps storage errors", async () => {
    const executeRaw = vi
      .fn()
      .mockResolvedValueOnce(4)
      .mockRejectedValueOnce(new Error("connection dropped"));
    const database = {
      $executeRaw: executeRaw,
    } as unknown as Database;
    const repository = createOrderImportRepository(database);

    await expect(repository.purgeExpiredPrintedText(now)).resolves.toBe(4);
    expect(executeRaw).toHaveBeenCalledOnce();
    await expect(repository.purgeExpiredPrintedText(now)).rejects.toThrow(
      "Document triage storage failed.",
    );
  });
});
