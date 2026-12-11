import type { Database } from "../../shared/database/create-database.js";
import type { OrderStatus } from "../../shared/database/generated/enums.js";
import {
  erpValuesAppliedNote,
  retryableFailureBefore,
  staleSendingBefore,
  takeoverNote,
  type FailedDelivery,
  type OrderDeliveryRepository,
  type StatusWrite,
  type UnitPrice,
} from "./orders-delivery.js";
import { failSafely } from "./orders-storage.js";

// D4: the ERP values win; products and quantities never change.
function repricedItems(stored: UnitPrice[], erp: UnitPrice[]): UnitPrice[] {
  const erpPrices = new Map(
    erp.map((price) => [price.productCode, price.unitPriceCents]),
  );
  return stored.flatMap(({ productCode, unitPriceCents }) => {
    const erpPrice = erpPrices.get(productCode);
    return erpPrice === undefined || erpPrice === unitPriceCents
      ? []
      : [{ productCode, unitPriceCents: erpPrice }];
  });
}

// 35.1: the first entry into SENDING by time; the id breaks a tie.
const firstSending = {
  where: { toStatus: "SENDING" as const },
  orderBy: [{ changedAt: "asc" as const }, { id: "asc" as const }],
  select: { changedAt: true },
};

function historyEntry(
  { orderId, changedByUserId, changedAt }: StatusWrite,
  fromStatus: OrderStatus,
  toStatus: OrderStatus,
) {
  return { orderId, fromStatus, toStatus, changedByUserId, changedAt };
}

export function createOrdersDeliveryRepository(
  database: Database,
): OrderDeliveryRepository {
  // Leaves SENDING only for the claim that is still current, so a slow old
  // attempt cannot overwrite a newer one.
  function closeClaim(
    { orderId, claimedAt, changedByUserId, changedAt }: FailedDelivery,
    toStatus: OrderStatus,
    note: string | null,
    erpRetryNotBefore: Date | null,
  ) {
    return failSafely(() =>
      database.$transaction(async (transaction) => {
        // S3-38-A3: the ERP wait is written with the status, so it belongs
        // to this failure only; any other closing clears it.
        const updated = await transaction.order.updateMany({
          where: { id: orderId, status: "SENDING", updatedAt: claimedAt },
          data: { status: toStatus, updatedAt: changedAt, erpRetryNotBefore },
        });
        if (updated.count !== 1) return false;
        await transaction.orderStatusChange.create({
          data: {
            orderId,
            fromStatus: "SENDING",
            toStatus,
            changedByUserId,
            changedAt,
            note,
          },
        });
        return true;
      }),
    );
  }

  return {
    readSendSnapshot: (orderId) =>
      failSafely(async () => {
        const order = await database.order.findUnique({
          where: { id: orderId },
          select: {
            status: true,
            customerCode: true,
            erpOrderNumber: true,
            totalCents: true,
            updatedAt: true,
            items: {
              select: {
                productCode: true,
                quantity: true,
                unitPriceCents: true,
              },
            },
            statusChanges: { ...firstSending, take: 1 },
            _count: {
              select: { statusChanges: { where: { toStatus: "SEND_ERROR" } } },
            },
          },
        });
        if (order === null) return null;
        const { updatedAt, _count, items, statusChanges, ...stored } = order;
        return {
          ...stored,
          // Code point order, whatever the database collation is.
          items: items.sort((left, right) =>
            left.productCode < right.productCode ? -1 : 1,
          ),
          claimedAt: updatedAt,
          firstSendingAt: statusChanges[0]?.changedAt ?? null,
          sendErrorCount: _count.statusChanges,
        };
      }),

    readFirstSendingAt: (orderId) =>
      failSafely(async () => {
        const entry = await database.orderStatusChange.findFirst({
          ...firstSending,
          where: { ...firstSending.where, orderId },
        });
        return entry?.changedAt ?? null;
      }),

    // The conditional update is the lock: it takes the row until the commit,
    // and a concurrent claim then finds the condition no longer true.
    claimForSending: (claim) =>
      failSafely(() =>
        database.$transaction(async (transaction) => {
          const { orderId, changedAt } = claim;
          const data = {
            status: "SENDING" as const,
            updatedAt: changedAt,
            erpRetryNotBefore: null,
          };
          const claimed = await transaction.order.updateMany({
            where: {
              id: orderId,
              status: "SEND_ERROR",
              // D65: SEND_ERROR only 30 seconds after the failure.
              updatedAt: { lte: retryableFailureBefore(changedAt) },
              // S3-38-A3: and not before the ERP's advertised deadline.
              OR: [
                { erpRetryNotBefore: null },
                { erpRetryNotBefore: { lte: changedAt } },
              ],
            },
            data,
          });
          if (claimed.count === 1) {
            await transaction.orderStatusChange.create({
              data: historyEntry(claim, "SEND_ERROR", "SENDING"),
            });
            return true;
          }

          const takenOver = await transaction.order.updateMany({
            where: {
              id: orderId,
              status: "SENDING",
              updatedAt: { lt: staleSendingBefore(changedAt) },
            },
            data,
          });
          if (takenOver.count !== 1) return false;
          await transaction.orderStatusChange.createMany({
            data: [
              {
                ...historyEntry(claim, "SENDING", "SEND_ERROR"),
                note: takeoverNote,
              },
              historyEntry(claim, "SEND_ERROR", "SENDING"),
            ],
          });
          return true;
        }),
      ),

    markSent: (delivery) =>
      failSafely(() =>
        database.$transaction(async (transaction) => {
          const { orderId, erpOrderNumber, totalCents, changedAt } = delivery;
          const [current] = await transaction.$queryRaw<
            {
              status: OrderStatus;
              totalCents: number;
              erpOrderNumber: number | null;
            }[]
          >`
            SELECT status::text, total_cents AS "totalCents",
                   erp_order_number AS "erpOrderNumber"
            FROM orders WHERE id = ${orderId}::uuid FOR NO KEY UPDATE
          `;
          if (current?.status === "SENT" && current.erpOrderNumber !== null) {
            return {
              kind: "already_sent" as const,
              erpOrderNumber: current.erpOrderNumber,
            };
          }
          if (
            current?.status !== "SENDING" &&
            current?.status !== "SEND_ERROR"
          ) {
            return { kind: "stale" as const };
          }

          const stored = await transaction.orderItem.findMany({
            where: { orderId },
            select: { productCode: true, unitPriceCents: true },
          });
          const repriced = repricedItems(stored, delivery.unitPrices);
          const valuesDiffer =
            repriced.length > 0 || current.totalCents !== totalCents;

          await transaction.order.update({
            where: { id: orderId },
            data: {
              status: "SENT",
              erpOrderNumber,
              totalCents,
              updatedAt: changedAt,
              erpRetryNotBefore: null,
            },
          });
          for (const { productCode, unitPriceCents } of repriced) {
            await transaction.orderItem.update({
              where: { orderId_productCode: { orderId, productCode } },
              data: { unitPriceCents },
            });
          }
          await transaction.orderStatusChange.create({
            data: {
              ...historyEntry(delivery, current.status, "SENT"),
              note: valuesDiffer ? erpValuesAppliedNote : null,
            },
          });
          return { kind: "stored" as const, valuesDiffer };
        }),
      ),

    markRefused: (refusal) => closeClaim(refusal, "DRAFT", refusal.note, null),

    markSendFailed: (failure) =>
      closeClaim(failure, "SEND_ERROR", null, failure.retryNotBefore ?? null),
  };
}
