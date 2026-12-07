import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { Database } from "../../shared/database/create-database.js";
import type { ImportedOrderLine } from "./document-triage.order-lines.js";
import { storageCall } from "./document-triage.repository.js";

export type OrderImportClaim =
  | { outcome: "claimed"; token: string; orderId: string | null }
  | { outcome: "completed"; orderId: string }
  | { outcome: "in_progress" };

export interface OrderImportRepository {
  find(
    documentId: string,
  ): Promise<{ orderId: string | null; completed: boolean } | null>;
  /**
   * Reserves the document. An unfinished reservation made before `staleBefore`
   * is taken over, and its token can no longer write.
   */
  claim(
    documentId: string,
    at: Date,
    staleBefore: Date,
  ): Promise<OrderImportClaim>;
  holds(documentId: string, token: string): Promise<boolean>;
  attachOrder(
    documentId: string,
    token: string,
    orderId: string,
  ): Promise<boolean>;
  /** Writes the lines and marks the import finished, or neither. */
  complete(
    documentId: string,
    token: string,
    lines: ImportedOrderLine[],
    at: Date,
  ): Promise<boolean>;
  /** After a failure: forgets the claim, or frees it keeping its order. */
  release(documentId: string, token: string): Promise<void>;
  lines(orderId: string): Promise<ImportedOrderLine[]>;
}

const statusSchema = z.enum(["matched", "needs_review", "not_found"]);
// Older than any limit, so the next claim takes it over at once.
const released = new Date(0);

export function createOrderImportRepository(
  database: Database,
): OrderImportRepository {
  const unfinished = (documentId: string, token: string) => ({
    triageDocumentId: documentId,
    claimToken: token,
    completedAt: null,
  });

  const read = async (documentId: string) => {
    const row = await database.orderImport.findUnique({
      where: { triageDocumentId: documentId },
    });
    return row && { orderId: row.orderId, completed: row.completedAt !== null };
  };

  return {
    find: (documentId) => storageCall(() => read(documentId)),

    claim: (documentId, at, staleBefore) =>
      storageCall(async () => {
        const token = randomUUID();
        const inserted = await database.orderImport.createMany({
          data: {
            triageDocumentId: documentId,
            claimToken: token,
            claimedAt: at,
          },
          skipDuplicates: true,
        });
        if (inserted.count === 1) {
          return { outcome: "claimed", token, orderId: null };
        }
        // One conditional update: of two callers, only one matches.
        const [taken] = await database.orderImport.updateManyAndReturn({
          where: {
            triageDocumentId: documentId,
            completedAt: null,
            claimedAt: { lt: staleBefore },
          },
          data: { claimToken: token, claimedAt: at },
        });
        if (taken) {
          return { outcome: "claimed", token, orderId: taken.orderId };
        }
        const row = await read(documentId);
        return row?.completed && row.orderId
          ? { outcome: "completed", orderId: row.orderId }
          : { outcome: "in_progress" };
      }),

    holds: (documentId, token) =>
      storageCall(
        async () =>
          (await database.orderImport.count({
            where: unfinished(documentId, token),
          })) === 1,
      ),

    attachOrder: (documentId, token, orderId) =>
      storageCall(async () => {
        const updated = await database.orderImport.updateMany({
          where: unfinished(documentId, token),
          data: { orderId },
        });
        return updated.count === 1;
      }),

    complete: (documentId, token, lines, at) =>
      storageCall(() =>
        database.$transaction(async (transaction) => {
          // Taken first: the row stays locked until the lines are written.
          const [row] = await transaction.orderImport.updateManyAndReturn({
            where: {
              ...unfinished(documentId, token),
              orderId: { not: null },
            },
            data: { completedAt: at },
          });
          const orderId = row?.orderId;
          if (!orderId) return false;
          await transaction.orderImportLine.createMany({
            data: lines.map((line) => ({
              ...line,
              orderId,
              triageDocumentId: documentId,
            })),
          });
          return true;
        }),
      ),

    release: (documentId, token) =>
      storageCall(async () => {
        const forgotten = await database.orderImport.deleteMany({
          where: { ...unfinished(documentId, token), orderId: null },
        });
        if (forgotten.count === 0) {
          await database.orderImport.updateMany({
            where: unfinished(documentId, token),
            data: { claimedAt: released },
          });
        }
      }),

    lines: (orderId) =>
      storageCall(async () => {
        const rows = await database.orderImportLine.findMany({
          where: { orderId },
          orderBy: { lineNumber: "asc" },
        });
        return rows.map((row) => ({
          lineNumber: row.lineNumber,
          printedText: row.printedText,
          productCode: row.productCode,
          quantity: row.quantity,
          unit: row.unit,
          printedUnitPriceCents: row.printedUnitPriceCents,
          status: statusSchema.parse(row.status),
        }));
      }),
  };
}
