import { createHash } from "node:crypto";

import type { Database } from "../shared/database/create-database.js";
import type { PreparedHistory } from "./history-preflight.js";

class BusyHistoryLoad extends Error {}
class ConflictingHistory extends Error {}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function lineKey(sourceFile: string, sourceLine: number): string {
  return `${sourceFile}:${String(sourceLine)}`;
}

function prismaCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error))
    return undefined;
  const { code } = error;
  return typeof code === "string" && /^P\d{4}$/.test(code) ? code : undefined;
}

function chunks<T>(rows: T[], size = 400): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < rows.length; index += size)
    result.push(rows.slice(index, index + size));
  return result;
}

export async function writePreparedHistory(
  database: Database,
  prepared: PreparedHistory,
  reportCode: (code: string) => void = () => undefined,
): Promise<"completed" | "busy" | "failed"> {
  let run: { id: number };
  try {
    run = await database.syncRun.create({
      data: { kind: "history_load", startedAt: new Date(), result: "running" },
      select: { id: true },
    });
  } catch {
    return "failed";
  }

  try {
    await database.$transaction(
      async (transaction) => {
        const lock = await transaction.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(210, 10) AS locked
      `;
        if (lock[0]?.locked !== true) throw new BusyHistoryLoad();

        await transaction.syncRun.updateMany({
          where: {
            kind: "history_load",
            result: "running",
            id: { not: run.id },
          },
          data: {
            result: "interrupted",
            endedAt: new Date(),
            failureKind: "abandoned",
          },
        });

        const orders = prepared.orders.map((row) => ({
          ...row,
          payloadDigest: digest(row),
        }));
        const items = prepared.items.map((row) => ({
          ...row,
          payloadDigest: digest(row),
        }));
        const receivables = prepared.receivables.map((row) => ({
          ...row,
          payloadDigest: digest(row),
        }));

        for (const batch of chunks(orders)) {
          const stored = await transaction.historyOrder.findMany({
            where: { orderNumber: { in: batch.map((row) => row.orderNumber) } },
            select: { orderNumber: true, payloadDigest: true },
          });
          const expected = new Map(
            batch.map((row) => [row.orderNumber, row.payloadDigest]),
          );
          if (
            stored.some(
              (row) => row.payloadDigest !== expected.get(row.orderNumber),
            )
          )
            throw new ConflictingHistory();
        }
        for (const batch of chunks(items)) {
          const stored = await transaction.historyOrderItem.findMany({
            where: {
              OR: [
                {
                  identityDigest: {
                    in: batch.map((row) => row.identityDigest),
                  },
                },
                ...batch.map((row) => ({
                  sourceFile: row.sourceFile,
                  sourceLine: row.sourceLine,
                })),
              ],
            },
            select: {
              sourceFile: true,
              sourceLine: true,
              identityDigest: true,
              payloadDigest: true,
            },
          });
          const bySource = new Map(
            batch.map((row) => [lineKey(row.sourceFile, row.sourceLine), row]),
          );
          const byIdentity = new Map(
            batch.map((row) => [row.identityDigest, row]),
          );
          if (
            stored.some((row) => {
              const source = bySource.get(
                lineKey(row.sourceFile, row.sourceLine),
              );
              const identity = byIdentity.get(row.identityDigest);
              return (
                !source ||
                !identity ||
                source !== identity ||
                row.payloadDigest !== source.payloadDigest
              );
            })
          )
            throw new ConflictingHistory();
        }
        for (const batch of chunks(receivables)) {
          const stored = await transaction.historyReceivable.findMany({
            where: { number: { in: batch.map((row) => row.number) } },
            select: { number: true, payloadDigest: true },
          });
          const expected = new Map(
            batch.map((row) => [row.number, row.payloadDigest]),
          );
          if (
            stored.some((row) => row.payloadDigest !== expected.get(row.number))
          )
            throw new ConflictingHistory();
        }

        for (const batch of chunks(orders))
          await transaction.historyOrder.createMany({
            data: batch,
            skipDuplicates: true,
          });
        for (const batch of chunks(items))
          await transaction.historyOrderItem.createMany({
            data: batch,
            skipDuplicates: true,
          });
        for (const batch of chunks(receivables))
          await transaction.historyReceivable.createMany({
            data: batch,
            skipDuplicates: true,
          });
        // After a correct load the tables hold exactly this generation. A
        // stored row the generation no longer carries, or a row the
        // skipDuplicates above passed over, makes a count differ (D38).
        const [storedOrders, storedItems, storedReceivables] = [
          await transaction.historyOrder.count(),
          await transaction.historyOrderItem.count(),
          await transaction.historyReceivable.count(),
        ];
        if (
          storedOrders !== orders.length ||
          storedItems !== items.length ||
          storedReceivables !== receivables.length
        )
          throw new ConflictingHistory();
        for (const batch of chunks(prepared.issues))
          await transaction.historyLoadIssue.createMany({
            data: batch.map((row) => ({
              ...row,
              generationDigest: prepared.generationDigest,
            })),
            skipDuplicates: true,
          });
        await transaction.historyLoadCount.createMany({
          data: prepared.counts.map((row) => ({
            ...row,
            runId: run.id,
            generationDigest: prepared.generationDigest,
          })),
        });
        await transaction.syncRun.update({
          where: { id: run.id },
          data: { result: "completed", endedAt: new Date() },
        });
      },
      { maxWait: 10_000, timeout: 300_000 },
    );
    return "completed";
  } catch (error) {
    const code = prismaCode(error);
    if (code) reportCode(code);
    try {
      await database.syncRun.update({
        where: { id: run.id },
        data: {
          result: "failed",
          endedAt: new Date(),
          failureKind:
            error instanceof BusyHistoryLoad
              ? "busy"
              : error instanceof ConflictingHistory
                ? "conflict"
                : code === "P2028"
                  ? "timeout"
                  : "write_failed",
        },
      });
    } catch {
      // The next exclusive run marks a stranded running attempt interrupted.
    }
    return error instanceof BusyHistoryLoad ? "busy" : "failed";
  }
}
