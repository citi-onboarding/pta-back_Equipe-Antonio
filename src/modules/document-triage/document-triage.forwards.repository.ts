import type { Database } from "../../shared/database/create-database.js";
import { Prisma } from "../../shared/database/generated/client.js";
import { storageCall } from "./document-triage.repository.js";
import { triageResultSchema } from "./document-triage.schemas.js";

export type ForwardDestination = "FINANCE" | "MANAGER";

export interface ForwardSender {
  id: string;
  role: "SELLER" | "MANAGER";
}

export interface StoredForward {
  documentId: string;
  destination: ForwardDestination;
  summary: string | null;
  forwardedAt: string;
  forwardedBy: { role: "SELLER" | "MANAGER" };
}

export type ForwardOutcome =
  | { status: "created"; forward: StoredForward }
  | { status: "existing"; forward: StoredForward }
  | { status: "conflict" }
  | { status: "not-found" }
  | { status: "not-forwardable" };

export type ForwardBox =
  | { box: "received"; role: ForwardDestination }
  | { box: "sent"; senderId: string };

export interface ForwardListItem extends StoredForward {
  fileName: string;
  fileAvailable: boolean;
}

export interface ForwardReader {
  id: string;
  role: "SELLER" | "MANAGER" | "FINANCE";
}

export interface ForwardState {
  canForward: boolean;
  forward: { destination: ForwardDestination; forwardedAt: string } | null;
}

export interface DocumentForwardsRepository {
  forward(input: {
    documentId: string;
    destination: ForwardDestination;
    sender: ForwardSender;
    at: Date;
  }): Promise<ForwardOutcome>;
  list(
    box: ForwardBox,
    page: number,
    at: Date,
  ): Promise<{ items: ForwardListItem[]; page: number; totalPages: number }>;
  /**
   * Clears the summary of every forward and stored triage result whose PDF is
   * due (`delete_after <= now`); answers how many summaries were cleared.
   */
  purgeExpiredSummaries(now: Date): Promise<number>;
  /** The PDF for its sender or the destination role; null for anyone else. */
  file(
    documentId: string,
    reader: ForwardReader,
    at: Date,
  ): Promise<{ content: Buffer; fileName: string } | { purged: true } | null>;
  /** What the uploader can do with an own triage; null if it is not theirs. */
  state(
    documentId: string,
    uploaderId: string,
    at: Date,
  ): Promise<ForwardState | null>;
}

const pageSize = 20;

type SenderRole = StoredForward["forwardedBy"]["role"];

interface ForwardListRow {
  triage_document_id: string;
  destination: string;
  summary: string | null;
  forwarded_at: Date;
  forwarded_by_role: string;
  file_name: string;
  /** Before delete_after and while the PDF bytes are still stored. */
  file_available: boolean;
}

function storedForward(row: {
  triageDocumentId: string;
  destination: string;
  summary: string | null;
  forwardedAt: Date;
  forwardedByRole: string;
}): StoredForward {
  return {
    documentId: row.triageDocumentId,
    destination: row.destination as ForwardDestination,
    summary: row.summary,
    forwardedAt: row.forwardedAt.toISOString(),
    forwardedBy: { role: row.forwardedByRole as SenderRole },
  };
}

/** The summary the triage stored, or null for results stored before it. */
function storedSummary(result: unknown): string | null {
  const parsed = triageResultSchema.safeParse(result);
  return parsed.success ? (parsed.data.forwarding?.summary ?? null) : null;
}

export function createDocumentForwardsRepository(
  database: Database,
): DocumentForwardsRepository {
  return {
    async forward({ documentId, destination, sender, at }) {
      return storageCall(() =>
        database.$transaction(async (transaction) => {
          // Locked for share: the triage cannot change or be purged while the
          // forward copies its summary and deadline.
          const [triage] = await transaction.$queryRaw<
            {
              status: string;
              document_type: string | null;
              result: unknown;
              delete_after: Date;
            }[]
          >`
            SELECT status::text AS status, document_type::text AS document_type,
                   result, delete_after
            FROM triage_documents
            WHERE id = ${documentId}::uuid
              AND uploaded_by_user_id = ${sender.id}::uuid
              AND status IN ('classified', 'unreadable', 'failed')
              AND delete_after > ${at}
            FOR SHARE`;
          if (triage === undefined) return { status: "not-found" as const };
          if (
            triage.status !== "classified" ||
            triage.document_type !== "other"
          ) {
            return { status: "not-forwardable" as const };
          }
          const inserted = await transaction.$executeRaw`
            INSERT INTO document_forwards (
              triage_document_id, destination, summary,
              forwarded_by_user_id, forwarded_by_role, forwarded_at, delete_after
            ) VALUES (
              ${documentId}::uuid, ${destination}, ${storedSummary(triage.result)},
              ${sender.id}::uuid, ${sender.role}, ${at}, ${triage.delete_after}
            )
            ON CONFLICT (triage_document_id) DO NOTHING`;
          const forward = storedForward(
            await transaction.documentForward.findUniqueOrThrow({
              where: { triageDocumentId: documentId },
              select: {
                triageDocumentId: true,
                destination: true,
                summary: true,
                forwardedAt: true,
                forwardedByRole: true,
              },
            }),
          );
          if (inserted === 1) return { status: "created" as const, forward };
          return forward.destination === destination
            ? { status: "existing" as const, forward }
            : { status: "conflict" as const };
        }),
      );
    },
    async list(box, page, at) {
      const filter =
        box.box === "received"
          ? Prisma.sql`f.destination = ${box.role}`
          : Prisma.sql`f.forwarded_by_user_id = ${box.senderId}::uuid`;
      const [[counted], rows] = await storageCall(() =>
        Promise.all([
          database.$queryRaw<{ count: number }[]>`
            SELECT count(*)::int AS count FROM document_forwards f
            WHERE ${filter}`,
          database.$queryRaw<ForwardListRow[]>`
            SELECT f.triage_document_id, f.destination,
                   CASE WHEN f.delete_after > ${at} THEN f.summary END
                     AS summary,
                   f.forwarded_at, f.forwarded_by_role,
                   CASE WHEN f.delete_after > ${at} THEN t.file_name ELSE 'apagado' END
                     AS file_name,
                   (f.delete_after > ${at} AND octet_length(t.content) > 0)
                     AS file_available
            FROM document_forwards f
            JOIN triage_documents t ON t.id = f.triage_document_id
            WHERE ${filter}
            ORDER BY f.forwarded_at DESC, f.triage_document_id DESC
            LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        ]),
      );
      const count = counted?.count ?? 0;
      return {
        items: rows.map((row) => ({
          ...storedForward({
            triageDocumentId: row.triage_document_id,
            destination: row.destination,
            summary: row.summary,
            forwardedAt: row.forwarded_at,
            forwardedByRole: row.forwarded_by_role,
          }),
          fileName: row.file_name,
          fileAvailable: row.file_available,
        })),
        page,
        totalPages: Math.ceil(count / pageSize),
      };
    },
    purgeExpiredSummaries: (now) =>
      storageCall(() =>
        database.$transaction(async (transaction) => {
          // The result first: it holds a copy of the summary of every due
          // document, forwarded or not. A result with no `forwarding`, or with
          // a null summary, is not selected, so a repeat changes nothing.
          await transaction.$executeRaw`
            UPDATE triage_documents
            SET result = jsonb_set(result, '{forwarding,summary}', 'null'::jsonb)
            WHERE delete_after <= ${now}::timestamptz
              AND result -> 'forwarding' ->> 'summary' IS NOT NULL`;
          return transaction.$executeRaw`
            UPDATE document_forwards SET summary = NULL
            WHERE delete_after <= ${now}::timestamptz
              AND summary IS NOT NULL`;
        }),
      ),
    async file(documentId, reader, at) {
      const row = await storageCall(() =>
        database.documentForward.findFirst({
          where: {
            triageDocumentId: documentId,
            OR: [
              { forwardedByUserId: reader.id },
              ...(reader.role === "SELLER"
                ? []
                : [{ destination: reader.role }]),
            ],
          },
          select: {
            deleteAfter: true,
            triageDocument: { select: { content: true, fileName: true } },
          },
        }),
      );
      if (row === null) return null;
      if (row.deleteAfter <= at || row.triageDocument.content.length === 0) {
        return { purged: true };
      }
      return {
        content: Buffer.from(row.triageDocument.content),
        fileName: row.triageDocument.fileName,
      };
    },
    async state(documentId, uploaderId, at) {
      const row = await storageCall(() =>
        database.triageDocument.findFirst({
          where: {
            id: documentId,
            uploadedByUserId: uploaderId,
            status: { in: ["classified", "unreadable", "failed"] },
          },
          select: {
            status: true,
            documentType: true,
            deleteAfter: true,
            forward: { select: { destination: true, forwardedAt: true } },
          },
        }),
      );
      if (row === null) return null;
      const forward =
        row.forward === null
          ? null
          : {
              destination: row.forward.destination as ForwardDestination,
              forwardedAt: row.forward.forwardedAt.toISOString(),
            };
      return {
        canForward:
          forward === null &&
          row.status === "classified" &&
          row.documentType === "other" &&
          row.deleteAfter > at,
        forward,
      };
    },
  };
}
