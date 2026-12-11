import type { Database } from "../../shared/database/create-database.js";
import type { OrderStatus } from "../../shared/database/generated/enums.js";
import { Prisma } from "../../shared/database/generated/client.js";
import { ERP_RECEIVABLES_START } from "../../shared/erp/erp-receivables-start.js";
import { databaseDateToIsoDay } from "../../shared/time/business-date.js";
import type {
  ImportedItemsOutcome,
  ItemsReplacement,
  ItemToStore,
  NewDraft,
  OrderFilters,
  OrdersRepository,
  OrderTransactionStep,
  ReadScope,
} from "./orders.service.js";
import { createOrdersApprovalRepository } from "./orders-approval.repository.js";
import { createOrdersDeliveryRepository } from "./orders-delivery.repository.js";
import {
  failSafely,
  lockSellerAndCustomer,
  sumInTransitCents,
} from "./orders-storage.js";

function samePriceAndReview(
  current: ItemToStore | undefined,
  expected: ItemToStore,
): boolean {
  return (
    current?.unitPriceCents === expected.unitPriceCents &&
    current.needsReview === expected.needsReview
  );
}

function sameItems(
  current: ReadonlyMap<string, ItemToStore>,
  expected: ItemToStore[],
): boolean {
  return (
    current.size === expected.length &&
    expected.every((item) => {
      const stored = current.get(item.productCode);
      return (
        stored?.quantity === item.quantity && samePriceAndReview(stored, item)
      );
    })
  );
}

// Thrown inside a transaction to roll it back when an injected step refuses.
class StepDeclined extends Error {
  constructor() {
    super("The transaction step refused the write.");
  }
}

async function unlessDeclined<T>(
  run: () => Promise<T>,
  declined: T,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof StepDeclined) return declined;
    throw error;
  }
}

// The order and its first status change are saved together (RN-12).
async function insertDraft(
  transaction: Prisma.TransactionClient,
  draft: NewDraft,
) {
  const order = await transaction.order.create({
    data: {
      customerCode: draft.customerCode,
      createdByUserId: draft.createdByUserId,
      sellerCode: draft.sellerCode,
      status: "DRAFT",
      totalCents: 0,
      createdAt: draft.createdAt,
    },
    select: { id: true },
  });
  await transaction.orderStatusChange.create({
    data: {
      orderId: order.id,
      fromStatus: null,
      toStatus: "DRAFT",
      changedByUserId: draft.createdByUserId,
      changedAt: draft.createdAt,
    },
  });
  return order;
}

async function writeItems(
  transaction: Prisma.TransactionClient,
  replacement: ItemsReplacement,
) {
  await transaction.orderItem.deleteMany({
    where: { orderId: replacement.orderId },
  });
  await transaction.orderItem.createMany({
    data: replacement.items.map((item) => ({
      orderId: replacement.orderId,
      ...item,
    })),
  });
}

// Who may see which order (RN-08). It is part of every read query, never a
// filter afterwards.
function visibleTo(scope: ReadScope): Prisma.OrderWhereInput {
  if (scope === null) {
    return {};
  }
  return {
    OR: [
      { createdByUserId: scope.userId },
      { customer: { sellerCode: scope.sellerCode } },
    ],
  };
}

// Combined with AND, so that no filter can replace the visibility condition.
function listWhere(
  scope: ReadScope,
  { customer, status, seller }: OrderFilters,
): Prisma.OrderWhereInput {
  return {
    AND: [
      visibleTo(scope),
      customer === undefined ? {} : { customerCode: customer },
      status === undefined ? {} : { status },
      seller === undefined ? {} : { sellerCode: seller },
    ],
  };
}

const itemsSelect = {
  orderBy: { productCode: "asc" },
  select: {
    productCode: true,
    quantity: true,
    unitPriceCents: true,
    needsReview: true,
    product: { select: { description: true, unit: true } },
  },
} satisfies Prisma.Order$itemsArgs;

function toItem(
  item: Prisma.OrderItemGetPayload<{ select: typeof itemsSelect.select }>,
) {
  return {
    productCode: item.productCode,
    description: item.product.description,
    unit: item.product.unit,
    quantity: item.quantity,
    unitPriceCents: item.unitPriceCents,
    needsReview: item.needsReview,
  };
}

export function createOrdersRepository(database: Database): OrdersRepository {
  const delivery = createOrdersDeliveryRepository(database);
  const approval = createOrdersApprovalRepository(database);
  return {
    readFinanceQueue: () => approval.readFinanceQueue(),
    readApprovalFigures: (id) => approval.readApprovalFigures(id),
    findSellerPortfolio: (userId) => approval.findSellerPortfolio(userId),
    approveWaiting: (write) => approval.approveWaiting(write),
    forwardToFinance: (forward) => approval.forwardToFinance(forward),
    rejectWaiting: (rejection) => approval.rejectWaiting(rejection),
    claimForSending: (claim) => delivery.claimForSending(claim),
    markSendFailed: (failure) => delivery.markSendFailed(failure),
    readFirstSendingAt: (orderId) => delivery.readFirstSendingAt(orderId),

    returnToDraft: (write) =>
      failSafely(() =>
        database.$transaction(async (transaction) => {
          const {
            orderId,
            changedByUserId,
            changedAt,
            expectedStatus,
            expectedUpdatedAt,
            sellerCode,
            requireCreator,
            notes,
          } = write;
          const [current] = await transaction.$queryRaw<
            {
              status: OrderStatus;
              updatedAt: Date;
              customerCode: string;
              createdByUserId: string;
              erpRetryNotBefore: Date | null;
            }[]
          >`
            SELECT status::text AS status, updated_at AS "updatedAt",
              customer_code AS "customerCode", created_by_user_id AS "createdByUserId",
              erp_retry_not_before AS "erpRetryNotBefore"
            FROM orders WHERE id = ${orderId}::uuid
            FOR NO KEY UPDATE
          `;
          const conflict =
            current?.status === "SENDING" ? "being_sent" : "lost";
          if (
            current?.status !== expectedStatus ||
            current.updatedAt.getTime() !== expectedUpdatedAt.getTime() ||
            (requireCreator && current.createdByUserId !== changedByUserId)
          )
            return conflict;
          // S3-38-A3: the ERP's wait holds at the row lock too.
          if (
            current.erpRetryNotBefore !== null &&
            current.erpRetryNotBefore > changedAt
          )
            return "being_sent";

          const stillHeld = await lockSellerAndCustomer(transaction, {
            sellerId: changedByUserId,
            customerCode: current.customerCode,
            sellerCode,
          });
          if (!stillHeld) return conflict;

          await transaction.order.update({
            where: { id: orderId },
            data: {
              status: "DRAFT",
              updatedAt: changedAt,
              erpRetryNotBefore: null,
            },
          });
          const entry = { orderId, changedByUserId, changedAt };
          if (current.status === "SENDING") {
            await transaction.orderStatusChange.create({
              data: {
                ...entry,
                fromStatus: "SENDING",
                toStatus: "SEND_ERROR",
                note: notes.takeover,
              },
            });
          }
          await transaction.orderStatusChange.create({
            data: {
              ...entry,
              fromStatus:
                current.status === "SENDING" ? "SEND_ERROR" : current.status,
              toStatus: "DRAFT",
              note: notes.returned,
            },
          });
          return "returned";
        }),
      ),
    findSellerCode: (userId) =>
      failSafely(async () => {
        const user = await database.user.findUnique({
          where: { id: userId },
          select: { sellerCode: true },
        });
        return user?.sellerCode ?? null;
      }),

    // The portfolio is part of the query, never a filter afterwards.
    findCustomer: (code, portfolio) =>
      failSafely(async () => {
        const customer = await database.customer.findFirst({
          where: { erpCode: code, sellerCode: portfolio },
          select: {
            erpCode: true,
            companyName: true,
            sellerCode: true,
            status: true,
            creditLimitCents: true,
          },
        });
        if (customer === null) {
          return null;
        }
        return {
          code: customer.erpCode,
          companyName: customer.companyName,
          sellerCode: customer.sellerCode,
          status: customer.status,
          creditLimitCents: customer.creditLimitCents,
        };
      }),

    // The ERP status of a receivable can be stale, so only the paid date
    // decides whether it is unpaid.
    listUnpaidReceivables: (customerCode) =>
      failSafely(async () => {
        const receivables = await database.receivable.findMany({
          where: { customerCode, paidOn: null },
          select: { erpNumber: true, amountCents: true, dueOn: true },
        });
        return receivables.map((receivable) => ({
          number: receivable.erpNumber,
          amountCents: receivable.amountCents,
          dueOn: databaseDateToIsoDay(receivable.dueOn),
        }));
      }),

    readOrderCredit: (orderId, customerCode, billedBy) =>
      failSafely(() =>
        database.$transaction(
          async (transaction) => {
            const { creditLimitCents } =
              await transaction.customer.findUniqueOrThrow({
                where: { erpCode: customerCode },
                select: { creditLimitCents: true },
              });
            const receivables = await transaction.receivable.findMany({
              where: {
                customerCode,
                paidOn: null,
                issuedOn: {
                  gte: new Date(`${ERP_RECEIVABLES_START}T00:00:00Z`),
                },
              },
              select: { erpNumber: true, amountCents: true, dueOn: true },
            });
            const inTransit = await sumInTransitCents(transaction, {
              customerCodes: [customerCode],
              excludeOrderId: orderId,
              billedBy,
            });
            return {
              creditLimitCents,
              unpaidReceivables: receivables.map((receivable) => ({
                number: receivable.erpNumber,
                amountCents: receivable.amountCents,
                dueOn: databaseDateToIsoDay(receivable.dueOn),
              })),
              inTransitCents: inTransit.get(customerCode) ?? 0,
            };
          },
          { isolationLevel: "RepeatableRead" },
        ),
      ),

    findOrder: (id, options) =>
      failSafely(async () => {
        const includeFinanceRevision = options?.includeFinanceRevision ?? false;
        const read = (client: Prisma.TransactionClient) =>
          client.order.findUnique({
            where: { id },
            select: {
              id: true,
              status: true,
              customerCode: true,
              createdByUserId: true,
              totalCents: true,
              updatedAt: true,
              erpRetryNotBefore: true,
              items: itemsSelect,
              statusChanges: includeFinanceRevision
                ? {
                    where: { toStatus: "AWAITING_FINANCE" },
                    orderBy: { id: "desc" },
                    take: 1,
                    select: { id: true },
                  }
                : false,
            },
          });
        const order = includeFinanceRevision
          ? await database.$transaction(read, {
              isolationLevel: "RepeatableRead",
            })
          : await read(database);
        if (order === null) return null;
        return {
          id: order.id,
          status: order.status,
          customerCode: order.customerCode,
          createdByUserId: order.createdByUserId,
          totalCents: order.totalCents,
          updatedAt: order.updatedAt,
          erpRetryNotBefore: order.erpRetryNotBefore,
          items: order.items.map(toItem),
          financeRevision: includeFinanceRevision
            ? (order.statusChanges[0]?.id ?? null)
            : null,
        };
      }),
    findVisibleOrder: (id, scope) =>
      failSafely(async () => {
        const order = await database.order.findFirst({
          where: { id, AND: [visibleTo(scope)] },
          select: {
            id: true,
            status: true,
            createdByUserId: true,
            totalCents: true,
            erpOrderNumber: true,
            items: itemsSelect,
            customer: {
              select: {
                erpCode: true,
                companyName: true,
                sellerCode: true,
                creditLimitCents: true,
              },
            },
            statusChanges: {
              orderBy: [{ changedAt: "asc" }, { id: "asc" }],
              select: {
                fromStatus: true,
                toStatus: true,
                changedAt: true,
                note: true,
                // Never the e-mail of another user.
                changedBy: { select: { role: true, sellerCode: true } },
              },
            },
          },
        });
        if (order === null) {
          return null;
        }
        const { erpCode, ...customer } = order.customer;
        return {
          id: order.id,
          status: order.status,
          createdByUserId: order.createdByUserId,
          totalCents: order.totalCents,
          erpOrderNumber: order.erpOrderNumber,
          items: order.items.map(toItem),
          customer: { code: erpCode, ...customer },
          history: order.statusChanges,
        };
      }),

    listOrders: ({ scope, filters, page, pageSize }) =>
      failSafely(async () => {
        const where = listWhere(scope, filters);
        const [orders, count] = await database.$transaction(
          [
            database.order.findMany({
              where,
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              skip: (page - 1) * pageSize,
              take: pageSize,
              select: {
                id: true,
                sellerCode: true,
                createdAt: true,
                totalCents: true,
                status: true,
                erpOrderNumber: true,
                customer: { select: { erpCode: true, companyName: true } },
              },
            }),
            database.order.count({ where }),
          ],
          { isolationLevel: "RepeatableRead" },
        );
        return {
          orders: orders.map((order) => ({
            id: order.id,
            customer: {
              code: order.customer.erpCode,
              companyName: order.customer.companyName,
            },
            seller: order.sellerCode,
            createdAt: order.createdAt,
            totalCents: order.totalCents,
            status: order.status,
            erpOrderNumber: order.erpOrderNumber,
          })),
          count,
        };
      }),

    findProducts: (codes) =>
      failSafely(async () => {
        const products = await database.product.findMany({
          where: { erpCode: { in: codes } },
          select: {
            erpCode: true,
            description: true,
            unit: true,
            listPriceCents: true,
            active: true,
          },
        });
        return products.map((product) => ({
          code: product.erpCode,
          description: product.description,
          unit: product.unit,
          listPriceCents: product.listPriceCents,
          active: product.active,
        }));
      }),

    // The conditional update both checks the status and takes the row lock
    // until the commit, so two replacements, or a replacement and a status
    // change, run one after the other. No row matched: the order is not a
    // DRAFT any more and nothing is touched.
    replaceItems: (replacement) =>
      failSafely(() =>
        database.$transaction(async (transaction) => {
          const locked = await transaction.order.updateMany({
            where: { id: replacement.orderId, status: "DRAFT" },
            data: {
              totalCents: replacement.totalCents,
              updatedAt: replacement.changedAt,
            },
          });
          if (locked.count === 0) {
            return false;
          }
          await writeItems(transaction, replacement);
          return true;
        }),
      ),

    // The row lock is taken first, as in replaceItems, so a manual edit and
    // this fill run one after the other. Items already in the draft were put
    // by hand (ADR-0026) and are kept.
    fillImportedItems: (replacement, step) =>
      failSafely(() =>
        unlessDeclined<ImportedItemsOutcome>(
          () =>
            database.$transaction(async (transaction) => {
              const [order] = await transaction.$queryRaw<{ status: string }[]>`
                SELECT status FROM orders
                WHERE id = ${replacement.orderId}::uuid
                FOR UPDATE
              `;
              if (order?.status !== "DRAFT") return "not_draft";
              const kept =
                (await transaction.orderItem.count({
                  where: { orderId: replacement.orderId },
                })) > 0;
              if (!kept) {
                await transaction.order.update({
                  where: { id: replacement.orderId },
                  data: {
                    totalCents: replacement.totalCents,
                    updatedAt: replacement.changedAt,
                  },
                });
                await writeItems(transaction, replacement);
              }
              if (!(await step(transaction, replacement.orderId))) {
                throw new StepDeclined();
              }
              return kept ? "kept" : "filled";
            }),
          "declined",
        ),
      ),

    withLockedDraftItems: (orderId, step) =>
      failSafely(() =>
        database.$transaction(async (transaction) => {
          const [order] = await transaction.$queryRaw<{ status: string }[]>`
            SELECT status FROM orders
            WHERE id = ${orderId}::uuid
            FOR UPDATE
          `;
          if (order?.status !== "DRAFT") return "not_draft" as const;
          const items = await transaction.orderItem.findMany({
            where: { orderId },
            select: { productCode: true, quantity: true },
          });
          return step(transaction, items);
        }),
      ),

    commitSubmission: (submission) =>
      failSafely(() =>
        database.$transaction(async (transaction) => {
          const {
            order,
            sellerCode,
            products,
            items,
            changedAt,
            totalCents,
            erpOrderNumbers,
          } = submission;
          // Draft replacement locks this same row before touching its items.
          const [current] = await transaction.$queryRaw<
            {
              status: string;
              customerCode: string;
              ownerId: string;
              totalCents: number;
              updatedAt: Date;
            }[]
          >`
            SELECT status::text, customer_code AS "customerCode",
                   created_by_user_id AS "ownerId", total_cents AS "totalCents",
                   updated_at AS "updatedAt"
            FROM orders WHERE id = ${order.id}::uuid FOR NO KEY UPDATE
          `;
          // The loser of two submissions finds the winner's SENDING here.
          if (current?.status === "SENDING") return "being_sent";
          // S3-38-A4: only a submission takes a DRAFT to CREDIT_BLOCKED, so
          // this one may be the second click of the one that just did. It gets
          // the same answer when it decides the same, and writes nothing.
          const booked = current?.status === "CREDIT_BLOCKED";
          if (current?.status !== "DRAFT" && !booked) return "not_draft";
          // The draft changed under this submission; a booked order left DRAFT.
          const changed = booked ? ("not_draft" as const) : ("stale" as const);
          if (
            current.ownerId !== order.createdByUserId ||
            current.customerCode !== order.customerCode
          ) {
            return "forbidden";
          }

          const stillHeld = await lockSellerAndCustomer(transaction, {
            sellerId: current.ownerId,
            customerCode: current.customerCode,
            sellerCode,
          });
          if (!stillHeld) return "forbidden";

          // A booked order was rewritten by the other submission, with the
          // lines and total it priced, which must be the ones priced here.
          if (
            booked
              ? current.totalCents !== totalCents
              : current.totalCents !== order.totalCents ||
                current.updatedAt.getTime() !== order.updatedAt?.getTime()
          ) {
            return changed;
          }
          const savedItems = await transaction.orderItem.findMany({
            where: { orderId: order.id },
          });
          const savedByCode = new Map(
            savedItems.map((item) => [item.productCode, item]),
          );
          if (
            !sameItems(savedByCode, booked ? items : order.items) ||
            products.length === 0
          ) {
            return changed;
          }

          const checkedProducts = new Map(
            products.map((product) => [product.code, product]),
          );
          const currentProducts = await transaction.$queryRaw<
            {
              code: string;
              unit: string;
              active: boolean;
              listPriceCents: number;
            }[]
          >`
            SELECT erp_code AS code, unit, active, list_price_cents AS "listPriceCents"
            FROM products WHERE erp_code IN (${Prisma.join([...checkedProducts.keys()])})
            ORDER BY erp_code FOR SHARE
          `;
          if (
            currentProducts.length !== checkedProducts.size ||
            currentProducts.some((product) => {
              const checked = checkedProducts.get(product.code);
              return (
                !product.active ||
                checked?.listPriceCents !== product.listPriceCents ||
                checked.unit !== product.unit
              );
            })
          ) {
            return changed;
          }

          // Orders already handed off that the ERP has not billed yet: no
          // title read carries their ERP order number (D29).
          const inTransit = await sumInTransitCents(transaction, {
            customerCodes: [current.customerCode],
            excludeOrderId: order.id,
            billedBy: { erpOrderNumbers },
          });
          const decision = submission.decide(
            inTransit.get(current.customerCode) ?? 0,
          );
          if (booked) {
            return decision.status === "CREDIT_BLOCKED"
              ? decision
              : "not_draft";
          }
          // A read-only decision still needs the same locks and rechecks.
          if (decision.status === "REVALIDATE") return decision;
          const { status } = decision;

          const locked = await transaction.order.updateMany({
            where: { id: order.id, status: "DRAFT" },
            data: { status, totalCents, updatedAt: changedAt },
          });
          if (locked.count === 0) return "not_draft";

          for (const item of items) {
            if (samePriceAndReview(savedByCode.get(item.productCode), item))
              continue;
            await transaction.orderItem.update({
              where: {
                orderId_productCode: {
                  orderId: order.id,
                  productCode: item.productCode,
                },
              },
              data: {
                unitPriceCents: item.unitPriceCents,
                needsReview: item.needsReview,
              },
            });
          }

          await transaction.orderStatusChange.create({
            data: {
              orderId: order.id,
              fromStatus: "DRAFT",
              toStatus: status,
              changedByUserId: current.ownerId,
              changedAt,
              // D47: status notes never carry credit figures; a system
              // transition stores no note.
            },
          });
          return decision;
        }),
      ),

    createDraft: (draft) =>
      failSafely(() =>
        database.$transaction((transaction) => insertDraft(transaction, draft)),
      ),

    createLinkedDraft: (draft, step: OrderTransactionStep) =>
      failSafely(() =>
        unlessDeclined<{ id: string } | null>(
          () =>
            database.$transaction(async (transaction) => {
              const order = await insertDraft(transaction, draft);
              if (!(await step(transaction, order.id))) {
                throw new StepDeclined();
              }
              return order;
            }),
          null,
        ),
      ),
  };
}
