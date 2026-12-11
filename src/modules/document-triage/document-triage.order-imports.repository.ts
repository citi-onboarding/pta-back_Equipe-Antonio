import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { Database } from "../../shared/database/create-database.js";
import type { Prisma } from "../../shared/database/generated/client.js";
import type { ImportedOrderLine } from "./document-triage.order-lines.js";
import { storageCall } from "./document-triage.repository.js";

export type OrderImportClaim =
  | { outcome: "claimed"; token: string; orderId: string | null }
  | { outcome: "completed"; orderId: string }
  | { outcome: "in_progress" };

export interface StoredImportedOrderLine extends Omit<
  ImportedOrderLine,
  "printedText"
> {
  printedText: string | null;
  decision: "included" | "excluded" | null;
  decidedProductCode: string | null;
}

/** What the review checks of a stored line: the product the AI chose for it. */
export type ReviewLine = Pick<
  ImportedOrderLine,
  "lineNumber" | "productCode" | "status"
>;

export type LineDecision = { lineNumber: number } & (
  { decision: "included"; productCode: string } | { decision: "excluded" }
);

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
  /**
   * Links a new draft to the reservation, inside the transaction that creates
   * it (ADR-0026). False, and nothing written, when the token lost the claim.
   */
  linkOrder(
    transaction: Prisma.TransactionClient,
    link: { documentId: string; token: string; orderId: string },
  ): Promise<boolean>;
  /**
   * Writes the lines and marks the import finished, inside the transaction
   * that fills the draft. False, and nothing written, when the token lost the
   * claim or the reservation is linked to another order.
   */
  complete(
    transaction: Prisma.TransactionClient,
    completion: {
      documentId: string;
      token: string;
      orderId: string;
      lines: ImportedOrderLine[];
      at: Date;
    },
  ): Promise<boolean>;
  /** After a failure: forgets the claim, or frees it keeping its order. */
  release(documentId: string, token: string): Promise<void>;
  lines(orderId: string, now: Date): Promise<StoredImportedOrderLine[]>;
  /** The lines of the order, read inside the review transaction. */
  reviewLines(
    transaction: Prisma.TransactionClient,
    orderId: string,
  ): Promise<ReviewLine[]>;
  /** Replaces the decisions and the review, inside the review transaction. */
  saveReview(
    transaction: Prisma.TransactionClient,
    review: {
      orderId: string;
      userId: string;
      itemsDigest: string;
      at: Date;
      decisions: LineDecision[];
    },
  ): Promise<void>;
  review(
    orderId: string,
  ): Promise<{ reviewedAt: Date; itemsDigest: string } | null>;
  /** Null for an order without imported lines. */
  reviewState(orderId: string): Promise<{ itemsDigest: string | null } | null>;
  /**
   * Clears stored `printed_text` to NULL for lines whose source triage PDF has
   * expired (`delete_after <= now`) or no longer exists, returning the count of
   * cleared rows.
   */
  purgeExpiredPrintedText(now: Date): Promise<number>;
}

const statusSchema = z.enum(["matched", "needs_review", "not_found"]);
const decisionSchema = z.enum(["included", "excluded"]).nullable();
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

    // Run inside the caller's transaction; its storage errors roll it back.
    linkOrder: async (transaction, { documentId, token, orderId }) => {
      const updated = await transaction.orderImport.updateMany({
        where: { ...unfinished(documentId, token), orderId: null },
        data: { orderId },
      });
      return updated.count === 1;
    },

    complete: async (
      transaction,
      { documentId, token, orderId, lines, at },
    ) => {
      // The row stays locked until the lines are written.
      const marked = await transaction.orderImport.updateMany({
        where: { ...unfinished(documentId, token), orderId },
        data: { completedAt: at },
      });
      if (marked.count !== 1) return false;
      await transaction.orderImportLine.createMany({
        data: lines.map((line) => ({
          ...line,
          orderId,
          triageDocumentId: documentId,
        })),
      });
      return true;
    },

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

    lines: (orderId, now) =>
      storageCall(async () => {
        const rows = await database.orderImportLine.findMany({
          where: { orderId },
          orderBy: { lineNumber: "asc" },
        });
        if (rows.length === 0) return [];
        const documentIds = [
          ...new Set(rows.map((row) => row.triageDocumentId)),
        ];
        const validDocuments = new Set(
          (
            await database.triageDocument.findMany({
              where: { id: { in: documentIds }, deleteAfter: { gt: now } },
              select: { id: true },
            })
          ).map((document) => document.id),
        );
        return rows.map((row) => ({
          lineNumber: row.lineNumber,
          printedText: validDocuments.has(row.triageDocumentId)
            ? row.printedText
            : null,
          productCode: row.productCode,
          quantity: row.quantity,
          unit: row.unit,
          printedUnitPriceCents: row.printedUnitPriceCents,
          status: statusSchema.parse(row.status),
          decision: decisionSchema.parse(row.decision),
          decidedProductCode: row.decidedProductCode,
        }));
      }),

    // Run inside the caller's transaction; its storage errors roll it back.
    reviewLines: async (transaction, orderId) =>
      (
        await transaction.orderImportLine.findMany({
          where: { orderId },
          select: { lineNumber: true, productCode: true, status: true },
        })
      ).map((line) => ({
        lineNumber: line.lineNumber,
        productCode: line.productCode,
        status: statusSchema.parse(line.status),
      })),

    saveReview: async (
      transaction,
      { orderId, userId, itemsDigest, at, decisions },
    ) => {
      for (const decided of decisions) {
        await transaction.orderImportLine.updateMany({
          where: { orderId, lineNumber: decided.lineNumber },
          data: {
            decision: decided.decision,
            decidedProductCode:
              decided.decision === "included" ? decided.productCode : null,
          },
        });
      }
      const data = { reviewedByUserId: userId, reviewedAt: at, itemsDigest };
      await transaction.orderImportReview.upsert({
        where: { orderId },
        create: { orderId, ...data },
        update: data,
      });
    },

    reviewState: (orderId) =>
      storageCall(async () => {
        const lines = await database.orderImportLine.count({
          where: { orderId },
        });
        if (lines === 0) return null;
        const review = await database.orderImportReview.findUnique({
          where: { orderId },
          select: { itemsDigest: true },
        });
        return { itemsDigest: review?.itemsDigest ?? null };
      }),

    review: (orderId) =>
      storageCall(() =>
        database.orderImportReview.findUnique({
          where: { orderId },
          select: { reviewedAt: true, itemsDigest: true },
        }),
      ),

    purgeExpiredPrintedText: (now) =>
      storageCall(
        () =>
          database.$executeRaw`
          UPDATE "order_import_lines" AS line
          SET "printed_text" = NULL
          WHERE line."printed_text" IS NOT NULL
            AND NOT EXISTS (
              SELECT 1
              FROM "triage_documents" AS doc
              WHERE doc."id" = line."triage_document_id"
                AND doc."delete_after" > ${now}::timestamptz
            )
        `,
      ),
  };
}
