import { createHash } from "node:crypto";

import type { AiCallerScope } from "../../shared/ai/customer-lookup.js";
import type { Database } from "../../shared/database/create-database.js";
import { Prisma } from "../../shared/database/generated/client.js";
import { SafeOperationalError } from "../../shared/http/problem.js";
import { triageResultSchema } from "./document-triage.schemas.js";
import type { PdfUpload } from "./document-triage.upload.js";

export interface StoredTriage {
  id: string;
  fileName: string;
  createdAt: Date;
}

export interface DocumentTriageRepository {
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
  ): Promise<{ content: Buffer; fileName: string } | null>;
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

export class TriageStorageError extends SafeOperationalError {
  constructor() {
    super("Document triage storage failed.");
    this.name = "TriageStorageError";
  }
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

function visibleWhere(scope: TriageReadScope, at: Date) {
  return {
    ...(scope.role === "SELLER" ? { uploadedByUserId: scope.id } : {}),
    deleteAfter: { gt: at },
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
  return {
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
      await storageCall(() =>
        database.triageDocument.update({
          where: { id, status: "processing" },
          data: {
            status: "classified",
            documentType,
            customerCode,
            result,
          },
        }),
      );
    },
    async finishUnreadable(id, result) {
      await storageCall(() =>
        database.triageDocument.update({
          where: { id, status: "processing" },
          data: { status: "unreadable", result },
        }),
      );
    },
    async finishFailed(id, result) {
      await storageCall(() =>
        database.triageDocument.update({
          where: { id, status: "processing" },
          data: { status: "failed", result },
        }),
      );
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
      if (row.status === "classified") return verifiedResult(row.result);
      if (row.result !== null) return verifiedResult(row.result);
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
