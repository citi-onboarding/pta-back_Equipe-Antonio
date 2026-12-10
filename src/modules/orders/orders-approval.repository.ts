import type { Database } from "../../shared/database/create-database.js";
import type { OrderStatus } from "../../shared/database/generated/enums.js";
import { ERP_RECEIVABLES_START } from "../../shared/erp/erp-receivables-start.js";
import type { OrderApprovalRepository } from "./orders-approval.js";
import type { StatusWrite } from "./orders-delivery.js";
import {
  failSafely,
  lockSellerAndCustomer,
  sumInTransitCents,
} from "./orders-storage.js";

export function readWaitingFinanceOrders(database: Database) {
  return failSafely(() =>
    database.$transaction(
      async (transaction) => {
        const orders = await transaction.order.findMany({
          where: { status: "AWAITING_FINANCE" },
          select: {
            id: true,
            totalCents: true,
            sellerCode: true,
            customer: { select: { companyName: true } },
            statusChanges: {
              where: { toStatus: "AWAITING_FINANCE" },
              orderBy: { id: "desc" },
              take: 1,
              select: { changedAt: true },
            },
          },
        });
        return orders.map(
          ({ id, totalCents, sellerCode, customer, statusChanges }) => {
            const [entry] = statusChanges;
            if (!entry)
              throw new Error("A waiting order has no finance entry.");
            return {
              id,
              totalCents,
              companyName: customer.companyName,
              seller: sellerCode,
              forwardedAt: entry.changedAt,
            };
          },
        );
      },
      { isolationLevel: "RepeatableRead" },
    ),
  );
}

export function createOrdersApprovalRepository(
  database: Database,
): OrderApprovalRepository {
  // The status changes only while it is still the expected one, atomically
  // with its history entry (RN-12).
  function transition(
    { orderId, changedByUserId, changedAt }: StatusWrite,
    fromStatus: OrderStatus,
    toStatus: OrderStatus,
    note: string,
  ) {
    return failSafely(() =>
      database.$transaction(async (transaction) => {
        const updated = await transaction.order.updateMany({
          where: { id: orderId, status: fromStatus },
          data: { status: toStatus, updatedAt: changedAt },
        });
        if (updated.count !== 1) return false;
        await transaction.orderStatusChange.create({
          data: {
            orderId,
            fromStatus,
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

  const readQueueSnapshot = (orderId?: string) =>
    failSafely(() =>
      database.$transaction(
        async (transaction) => {
          const waiting = await transaction.order.findMany({
            where: {
              status: "AWAITING_FINANCE",
              ...(orderId === undefined ? {} : { id: orderId }),
            },
            select: {
              id: true,
              sellerCode: true,
              totalCents: true,
              customer: {
                select: {
                  erpCode: true,
                  companyName: true,
                  creditLimitCents: true,
                },
              },
              statusChanges: {
                where: { toStatus: "AWAITING_FINANCE" },
                orderBy: { id: "desc" },
                take: 1,
                select: { id: true, changedAt: true, note: true },
              },
            },
          });
          const codes = [
            ...new Set(waiting.map((order) => order.customer.erpCode)),
          ];
          // Only titles issued since the coverage start, as the submission
          // counts them, so the queue shows the block the seller saw.
          const receivables = await transaction.receivable.findMany({
            where: {
              customerCode: { in: codes },
              paidOn: null,
              issuedOn: {
                gte: new Date(`${ERP_RECEIVABLES_START}T00:00:00Z`),
              },
            },
            select: {
              customerCode: true,
              erpNumber: true,
              amountCents: true,
              dueOn: true,
            },
          });
          const inTransitCents = await sumInTransitCents(transaction, {
            customerCodes: codes,
            billedBy: "synced-receivables",
          });

          return {
            waiting,
            unpaidReceivables: receivables.map((receivable) => ({
              customerCode: receivable.customerCode,
              number: receivable.erpNumber,
              amountCents: receivable.amountCents,
              dueOn: receivable.dueOn.toISOString().slice(0, 10),
            })),
            inTransitCents,
          };
        },
        // The figures of an order and of its customer come from one moment.
        { isolationLevel: "RepeatableRead" },
      ),
    );

  return {
    findSellerPortfolio: (userId) =>
      failSafely(async () => {
        const user = await database.user.findUnique({
          where: { id: userId },
          select: { role: true, sellerCode: true },
        });
        if (user?.role !== "SELLER") return null;
        return user.sellerCode?.trim() ? user.sellerCode : null;
      }),

    // The locks follow the submission commit: order, then seller and customer.
    approveWaiting: ({
      orderId,
      creatorId,
      sellerCode,
      changedByUserId,
      changedAt,
      authorizedBy,
      expectedFinanceRevision,
      erpOrderNumbers,
      decide,
    }) =>
      failSafely(() =>
        database.$transaction(async (transaction) => {
          const [current] = await transaction.$queryRaw<
            { status: OrderStatus; customerCode: string }[]
          >`
            SELECT status::text, customer_code AS "customerCode"
            FROM orders WHERE id = ${orderId}::uuid FOR NO KEY UPDATE
          `;
          if (current?.status !== "AWAITING_FINANCE") return "lost";

          // Read after acquiring the lock so a forwarding that committed while
          // this request was waiting is visible in the next statement.
          const latestForward = await transaction.orderStatusChange.findFirst({
            where: { orderId, toStatus: "AWAITING_FINANCE" },
            orderBy: { id: "desc" },
            select: { id: true },
          });
          if ((latestForward?.id ?? null) !== expectedFinanceRevision) {
            return "lost";
          }

          const stillHeld = await lockSellerAndCustomer(transaction, {
            sellerId: creatorId,
            customerCode: current.customerCode,
            sellerCode,
          });
          if (!stillHeld) return "transferred";

          const inTransit = await sumInTransitCents(transaction, {
            customerCodes: [current.customerCode],
            excludeOrderId: orderId,
            billedBy: { erpOrderNumbers },
          });
          const ceiling = decide(inTransit.get(current.customerCode) ?? 0);
          if (!ceiling.withinCeiling)
            return { kind: "over_ceiling", ...ceiling.figures };

          await transaction.order.update({
            where: { id: orderId },
            data: { status: "SENDING", updatedAt: changedAt },
          });
          const entry = { orderId, changedByUserId, changedAt };
          // Inserted in this order: the history is read by id.
          await transaction.orderStatusChange.create({
            data: {
              ...entry,
              fromStatus: "AWAITING_FINANCE",
              toStatus: "APPROVED",
              note: authorizedBy ?? null,
            },
          });
          await transaction.orderStatusChange.create({
            data: { ...entry, fromStatus: "APPROVED", toStatus: "SENDING" },
          });
          return "approved";
        }),
      ),

    readFinanceQueue: () =>
      failSafely(async () => {
        const { waiting, unpaidReceivables, inTransitCents } =
          await readQueueSnapshot();
        return {
          unpaidReceivables,
          inTransitCents,
          orders: waiting.map(({ customer, statusChanges, ...order }) => {
            const [forward] = statusChanges;
            if (!forward?.note) {
              throw new Error("A waiting order has no justification.");
            }
            const { erpCode: code, ...rest } = customer;
            return {
              ...order,
              customer: { code, ...rest },
              justification: forward.note,
              forwardedAt: forward.changedAt,
            };
          }),
        };
      }),
    readApprovalFigures: async (orderId) => {
      const { waiting, unpaidReceivables, inTransitCents } =
        await readQueueSnapshot(orderId);
      const [order] = waiting;
      if (order === undefined) return null;
      return {
        financeRevision: order.statusChanges[0]?.id ?? null,
        totalCents: order.totalCents,
        creditLimitCents: order.customer.creditLimitCents,
        unpaidReceivables,
        inTransitCents: inTransitCents.get(order.customer.erpCode) ?? 0,
      };
    },

    forwardToFinance: ({ justification, ...write }) =>
      transition(write, "CREDIT_BLOCKED", "AWAITING_FINANCE", justification),

    rejectWaiting: ({ reason, ...write }) =>
      transition(write, "AWAITING_FINANCE", "REJECTED", reason),
  };
}
