import { createHash, randomUUID } from "node:crypto";

import { PDFDocument, StandardFonts } from "pdf-lib";
import { Client } from "pg";
import { expect, vi } from "vitest";

import type { Database } from "../../src/shared/database/create-database.js";

export const retentionMs = 90 * 24 * 60 * 60 * 1_000;
export const schedulerSecret = "s3-43-integration-only-scheduler-secret";
export const retentionFileName = "synthetic-retention.pdf";
export const retentionSummary = "S3-43 PDF summary marker";

export async function syntheticPdf(lines: string[]) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [index, line] of lines.entries()) {
    page.drawText(line, { x: 30, y: 750 - index * 24, font });
  }
  return Buffer.from(await pdf.save());
}

export function retentionDocument(
  uploadedByUserId: string,
  deleteAfter: Date,
  bytes: Buffer,
  documentType: "order" | "contract" | "other" = "other",
) {
  const id = randomUUID();
  const createdAt = new Date(deleteAfter.getTime() - retentionMs);
  return {
    id,
    uploadedByUserId,
    fileName: retentionFileName,
    sizeBytes: bytes.length,
    pageCount: 1,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    content: new Uint8Array(bytes),
    status: "classified" as const,
    documentType,
    createdAt,
    deleteAfter,
    result: {
      id,
      fileName: retentionFileName,
      createdAt: createdAt.toISOString(),
      status: "classified",
      documentType,
      reason: "Synthetic classification",
      customer: null,
      customerOptions: [],
      observations: [],
      steps: [],
      ...(documentType === "other"
        ? {
            forwarding: {
              summary: retentionSummary,
              suggestedDestination: "MANAGER",
            },
          }
        : {}),
    },
  };
}

type BarrierPoint =
  "forward-insert" | "forward-summary-update" | "result-update" | "pdf-update";
const events: Record<BarrierPoint, string> = {
  "forward-insert": "INSERT ON document_forwards",
  "forward-summary-update": "UPDATE OF summary ON document_forwards",
  "result-update": "UPDATE OF result ON triage_documents",
  "pdf-update": "UPDATE OF content ON triage_documents",
};
const barrierKey = 343_001;

export async function withRetentionBarrier(
  database: Database,
  postgresUrl: string,
  point: BarrierPoint,
  run: (barrier: {
    start: <T>(request: PromiseLike<T>) => Promise<T>;
    waitForBlocked: (count: number) => Promise<void>;
    release: () => Promise<void>;
  }) => Promise<void>,
) {
  const client = new Client({ connectionString: postgresUrl });
  await client.connect();
  const pending: Promise<unknown>[] = [];
  const table = point.startsWith("forward-")
    ? "document_forwards"
    : "triage_documents";
  let functionCreated = false;
  let triggerCreated = false;
  try {
    await client.query("SELECT pg_advisory_lock($1)", [barrierKey]);
    await client.query(`
      CREATE FUNCTION s343_wait_for_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(${barrierKey});
        RETURN NULL;
      END;
      $$`);
    functionCreated = true;
    await client.query(`
      CREATE TRIGGER s343_test_barrier BEFORE ${events[point]}
      FOR EACH STATEMENT EXECUTE FUNCTION s343_wait_for_test()`);
    triggerCreated = true;

    await run({
      start<T>(request: PromiseLike<T>) {
        const response = Promise.resolve(request);
        pending.push(response);
        void response.catch(() => undefined);
        return response;
      },
      async waitForBlocked(count) {
        await vi.waitFor(
          async () => {
            const [locks] = await database.$queryRaw<{ count: number }[]>`
            SELECT count(*)::int AS count FROM pg_locks
            WHERE locktype = 'advisory' AND classid = 0
              AND objid = ${barrierKey}::oid AND NOT granted`;
            expect(locks?.count).toBe(count);
          },
          { timeout: 8_000 },
        );
      },
      async release() {
        await client.query("SELECT pg_advisory_unlock_all()");
      },
    });
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock_all()");
      await Promise.allSettled(pending);
      if (triggerCreated) {
        await client.query(`DROP TRIGGER s343_test_barrier ON ${table}`);
      }
      if (functionCreated) {
        await client.query("DROP FUNCTION s343_wait_for_test()");
      }
    } finally {
      await client.end();
    }
  }
}
