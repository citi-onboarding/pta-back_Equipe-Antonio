import { createHash } from "node:crypto";

import type { AiCallerScope } from "../../shared/ai/customer-lookup.js";
import type { Database } from "../../shared/database/create-database.js";
import { Prisma } from "../../shared/database/generated/client.js";
import {
  HttpProblem,
  SafeOperationalError,
} from "../../shared/http/problem.js";
import { withoutPdfReadings } from "./document-triage.observations.js";
import {
  purgedFileDetail,
  triageResultSchema,
} from "./document-triage.schemas.js";
import type { PdfUpload } from "./document-triage.upload.js";

export interface StoredTriage {
  id: string;
  fileName: string;
  createdAt: Date;
}

export interface DocumentTriageRepository {
  purgeExpired(now: Date): Promise<number>;
  saveUnreadable(
    upload: PdfUpload,
    uploadedByUserId: string,
    at: Date,
  ): Promise<StoredTriage>;
  begin(
    upload: PdfUpload,
    uploadedByUserId: string,
    at: Date,
  ): Promise<StoredTriage>;
  finishClassified(
    id: string,
    documentType: "order" | "contract" | "other",
    customerCode: string | null,
    result: Prisma.InputJsonValue,
  ): Promise<void>;
  finishUnreadable(id: string, result: Prisma.InputJsonValue): Promise<void>;
  finishFailed(id: string, result: Prisma.InputJsonValue): Promise<void>;
  failInvalidResult(id: string): Promise<void>;
  list(
    scope: TriageReadScope,
    page: number,
    at: Date,
  ): Promise<{
    items: TriageListItem[];
    page: number;
    totalPages: number;
  }>;
  detail(scope: TriageReadScope, id: string, at: Date): Promise<unknown>;
  file(
    scope: TriageReadScope,
    id: string,
    at: Date,
  ): Promise<{ content: Buffer; fileName: string } | { purged: true } | null>;
}

export type TriageReadScope = AiCallerScope;

interface TriageListItem {
  id: string;
  fileName: string;
  createdAt: string;
  status: "classified" | "unreadable" | "failed";
  documentType: "order" | "contract" | "other" | null;
  customer: { code: string; companyName: string } | null;
}

const terminalStatuses = ["classified", "unreadable", "failed"] as const;
const pageSize = 20;
const purgeBatchSize = 100;
// A purge batch makes up to 101 database round trips, also from the local
// command far from the database, so it gets more than Prisma's 5 s default.
const purgeTransactionMaxWaitMs = 10_000;
const purgeTransactionTimeoutMs = 60_000;
const purgeTransactionOptions = {
  maxWait: purgeTransactionMaxWaitMs,
  timeout: purgeTransactionTimeoutMs,
};
const purgedFileName = "apagado";
const emptyContent = new Uint8Array(0);

export class TriageStorageError extends SafeOperationalError {
  constructor() {
    super("Document triage storage failed.");
    this.name = "TriageStorageError";
  }
}

/** The answer for a PDF whose 90 days have passed, shared by both file routes. */
export function goneProblem(): HttpProblem {
  return new HttpProblem(410, "Gone", purgedFileDetail);
}

export async function storageCall<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new TriageStorageError();
  }
}

function verifiedResult(value: unknown) {
  const parsed = triageResultSchema.safeParse(value);
  if (!parsed.success) throw new TriageStorageError();
  return parsed.data;
}

/**
 * The history kept once the PDF is purged (ADR-0030): no summary, no text
 * read from the PDF, and the `apagado` name. A result may also finish after
 * its PDF has already been purged.
 */
function purgedResult(result: Record<string, unknown>) {
  const forwarding = result.forwarding;
  return {
    ...withoutPdfReadings(result),
    ...(forwarding !== null &&
    typeof forwarding === "object" &&
    !Array.isArray(forwarding)
      ? { forwarding: { ...forwarding, summary: null } }
      : {}),
    fileName: purgedFileName,
  } as Prisma.InputJsonValue;
}

function visibleWhere(scope: TriageReadScope, at: Date) {
  return {
    ...(scope.role === "SELLER" ? { uploadedByUserId: scope.id } : {}),
    OR: [{ deleteAfter: { gt: at } }, { content: emptyContent }],
    status: { in: [...terminalStatuses] },
  };
}

export function createDocumentTriageRepository(
  database: Database,
): DocumentTriageRepository {
  const initialData = (
    upload: PdfUpload,
    uploadedByUserId: string,
    at: Date,
  ) => ({
    uploadedByUserId,
    fileName: upload.fileName,
    sizeBytes: upload.content.length,
    pageCount: upload.pageCount,
    sha256: createHash("sha256").update(upload.content).digest("hex"),
    content: new Uint8Array(upload.content),
    createdAt: at,
    deleteAfter: new Date(at.getTime() + 90 * 24 * 60 * 60 * 1_000),
  });
  const finishProcessing = async (
    id: string,
    data: Prisma.TriageDocumentUpdateInput,
    result: Prisma.InputJsonValue,
  ) => {
    await storageCall(() =>
      database.$transaction(async (transaction) => {
        const saved = await transaction.triageDocument.update({
          where: { id, status: "processing" },
          data,
          select: { fileName: true },
        });
        if (saved.fileName === purgedFileName) {
          if (typeof result !== "object" || Array.isArray(result)) {
            throw new TriageStorageError();
          }
          const resultObject = result as Record<string, Prisma.InputJsonValue>;
          await transaction.triageDocument.update({
            where: { id },
            data: { result: purgedResult(resultObject) },
          });
        }
      }),
    );
  };
  return {
    async purgeExpired(now) {
      let purged = 0;
      for (;;) {
        const batchCount = await storageCall(() =>
          database.$transaction(async (transaction) => {
            const rows = await transaction.triageDocument.findMany({
              where: {
                deleteAfter: { lte: now },
                content: { not: emptyContent },
              },
              orderBy: [{ deleteAfter: "asc" }, { id: "asc" }],
              take: purgeBatchSize,
              select: { id: true, result: true },
            });
            let changed = 0;
            for (const row of rows) {
              const result =
                row.result !== null &&
                typeof row.result === "object" &&
                !Array.isArray(row.result)
                  ? purgedResult(row.result)
                  : undefined;
              const update = await transaction.triageDocument.updateMany({
                where: {
                  id: row.id,
                  deleteAfter: { lte: now },
                  content: { not: emptyContent },
                },
                data: {
                  content: emptyContent,
                  fileName: purgedFileName,
                  ...(result === undefined ? {} : { result }),
                },
              });
              changed += update.count;
            }
            return { selected: rows.length, changed };
          }, purgeTransactionOptions),
        );
        purged += batchCount.changed;
        if (batchCount.selected < purgeBatchSize) return purged;
      }
    },
    async saveUnreadable(upload, uploadedByUserId, at) {
      return storageCall(() =>
        database.triageDocument.create({
          data: {
            ...initialData(upload, uploadedByUserId, at),
            pageCount: null,
            status: "unreadable",
          },
          select: { id: true, fileName: true, createdAt: true },
        }),
      );
    },
    async begin(upload, uploadedByUserId, at) {
      return storageCall(() =>
        database.triageDocument.create({
          data: {
            ...initialData(upload, uploadedByUserId, at),
            status: "processing",
          },
          select: { id: true, fileName: true, createdAt: true },
        }),
      );
    },
    async finishClassified(id, documentType, customerCode, result) {
      await finishProcessing(
        id,
        { status: "classified", documentType, customerCode, result },
        result,
      );
    },
    async finishUnreadable(id, result) {
      await finishProcessing(id, { status: "unreadable", result }, result);
    },
    async finishFailed(id, result) {
      await finishProcessing(id, { status: "failed", result }, result);
    },
    async failInvalidResult(id) {
      await storageCall(() =>
        database.triageDocument.updateMany({
          where: { id, status: { in: ["processing", "unreadable"] } },
          data: {
            status: "failed",
            documentType: null,
            customerCode: null,
            result: Prisma.DbNull,
          },
        }),
      );
    },
    async list(scope, page, at) {
      const where = visibleWhere(scope, at);
      const [count, rows] = await storageCall(() =>
        Promise.all([
          database.triageDocument.count({ where }),
          database.triageDocument.findMany({
            where,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            skip: (page - 1) * pageSize,
            take: pageSize,
            select: {
              id: true,
              fileName: true,
              createdAt: true,
              status: true,
              documentType: true,
              result: true,
            },
          }),
        ]),
      );
      return {
        items: rows.map((row) => ({
          id: row.id,
          fileName: row.fileName,
          createdAt: row.createdAt.toISOString(),
          status: row.status as TriageListItem["status"],
          documentType: row.documentType,
          customer:
            row.status === "classified"
              ? verifiedResult(row.result).customer
              : null,
        })),
        page,
        totalPages: Math.ceil(count / pageSize),
      };
    },
    async detail(scope, id, at) {
      const row = await storageCall(() =>
        database.triageDocument.findFirst({
          where: { id, ...visibleWhere(scope, at) },
          select: {
            id: true,
            fileName: true,
            createdAt: true,
            status: true,
            result: true,
          },
        }),
      );
      if (row === null) return null;
      if (row.status === "classified")
        return { ...verifiedResult(row.result), fileName: row.fileName };
      if (row.result !== null)
        return { ...verifiedResult(row.result), fileName: row.fileName };
      return {
        id: row.id,
        fileName: row.fileName,
        createdAt: row.createdAt.toISOString(),
        status: row.status,
        documentType: null,
        reason:
          row.status === "unreadable"
            ? "Não foi possível ler este arquivo"
            : null,
        customer: null,
        customerOptions: [],
        observations: [],
        steps: [],
      };
    },
    async file(scope, id, at) {
      const row = await storageCall(() =>
        database.triageDocument.findFirst({
          where: { id, ...visibleWhere(scope, at) },
          select: { content: true, fileName: true },
        }),
      );
      if (row === null) return null;
      if (row.content.length === 0) return { purged: true };
      return { content: Buffer.from(row.content), fileName: row.fileName };
    },
  };
}

export async function recoverAbandonedTriageDocuments(
  transaction: Prisma.TransactionClient,
  documentIds: string[],
): Promise<void> {
  const documents = await transaction.triageDocument.findMany({
    where: { id: { in: documentIds }, status: "processing" },
    select: { id: true, fileName: true, createdAt: true },
  });
  for (const document of documents) {
    const result = triageResultSchema.parse({
      id: document.id,
      fileName: document.fileName,
      createdAt: document.createdAt.toISOString(),
      status: "failed",
      documentType: null,
      reason: null,
      customer: null,
      customerOptions: [],
      observations: [],
      steps: [{ kind: "failure", summary: "A análise foi interrompida" }],
    });
    await transaction.triageDocument.updateMany({
      where: { id: document.id, status: "processing" },
      data: {
        status: "failed",
        documentType: null,
        customerCode: null,
        result,
      },
    });
  }
}
