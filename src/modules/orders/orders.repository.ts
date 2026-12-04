import type { Database } from "../../shared/database/create-database.js";
import { Prisma } from "../../shared/database/generated/client.js";
import { databaseDateToIsoDay } from "../../shared/time/business-date.js";
import type {
  ItemToStore,
  OrderFilters,
  OrdersRepository,
  ReadScope,
} from "./orders.service.js";

class OrdersStorageError extends Error {
  override readonly name = "OrdersStorageError";

  constructor() {
    super("Order data could not be read or saved.");
  }
}

// A database error message can carry the values of the query (a company name,
// a code), and the shared error handler logs it. Rethrow a generic error with
// no message of the original and no cause, for reads and for writes.
async function failSafely<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new OrdersStorageError();
  }
}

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
  return {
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

    customerExists: (code) =>
      failSafely(async () => {
        const count = await database.customer.count({
          where: { erpCode: code },
        });
        return count > 0;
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

    findOrder: (id) =>
      failSafely(async () => {
        const order = await database.order.findUnique({
          where: { id },
          select: {
            id: true,
            status: true,
            customerCode: true,
            createdByUserId: true,
            totalCents: true,
            updatedAt: true,
            items: itemsSelect,
          },
        });
        if (order === null) {
          return null;
        }
        return {
          id: order.id,
          status: order.status,
          customerCode: order.customerCode,
          createdByUserId: order.createdByUserId,
          totalCents: order.totalCents,
          updatedAt: order.updatedAt,
          items: order.items.map(toItem),
        };
      }),

    findVisibleOrder: (id, scope) =>
      failSafely(async () => {
        const order = await database.order.findFirst({
          where: { id, AND: [visibleTo(scope)] },
          select: {
            id: true,
            status: true,
            totalCents: true,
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
          totalCents: order.totalCents,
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
          await transaction.orderItem.deleteMany({
            where: { orderId: replacement.orderId },
          });
          await transaction.orderItem.createMany({
            data: replacement.items.map((item) => ({
              orderId: replacement.orderId,
              ...item,
            })),
          });
          return true;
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
          if (current?.status !== "DRAFT") return "not_draft";
          if (
            current.ownerId !== order.createdByUserId ||
            current.customerCode !== order.customerCode
          ) {
            return "forbidden";
          }

          const [seller] = await transaction.$queryRaw<{ id: string }[]>`
            SELECT id FROM users
            WHERE id = ${current.ownerId}::uuid AND role = 'SELLER'
              AND seller_code = ${sellerCode}
            FOR SHARE
          `;
          // D29: submissions of the same customer queue here. NO KEY UPDATE
          // still lets order inserts and title upserts take their KEY SHARE.
          // The lock is its own statement: the sum of the orders in transit
          // below must start after the wait, or in READ COMMITTED it would
          // miss the order the other submission just committed.
          const [customer] = await transaction.$queryRaw<{ code: string }[]>`
            SELECT erp_code AS code FROM customers
            WHERE erp_code = ${current.customerCode} AND seller_code = ${sellerCode}
            FOR NO KEY UPDATE
          `;
          if (!seller || !customer) return "forbidden";

          if (
            current.totalCents !== order.totalCents ||
            current.updatedAt.getTime() !== order.updatedAt?.getTime()
          ) {
            return "stale";
          }
          const savedItems = await transaction.orderItem.findMany({
            where: { orderId: order.id },
          });
          const savedByCode = new Map(
            savedItems.map((item) => [item.productCode, item]),
          );
          if (!sameItems(savedByCode, order.items) || products.length === 0) {
            return "stale";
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
            return "stale";
          }

          // Orders already handed off that the ERP has not billed yet: no
          // title read carries their ERP order number (D29).
          const [inTransit] = await transaction.$queryRaw<{ cents: bigint }[]>`
            SELECT COALESCE(SUM(total_cents), 0)::bigint AS cents FROM orders
            WHERE customer_code = ${current.customerCode}
              AND id <> ${order.id}::uuid
              AND status IN ('SENDING', 'SENT', 'APPROVED', 'SEND_ERROR')
              AND (erp_order_number IS NULL
                OR erp_order_number <> ALL(${erpOrderNumbers}::int[]))
          `;
          const decision = submission.decide(Number(inTransit?.cents ?? 0));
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
              note:
                decision.status === "CREDIT_BLOCKED"
                  ? JSON.stringify({
                      reasons: decision.result.reasons,
                      credit: decision.result.credit,
                    })
                  : null,
            },
          });
          return decision;
        }),
      ),

    // The history entry is written only if this update changed the order:
    // the sender may have moved it before failing.
    markSendError: ({ orderId, changedByUserId, changedAt }) =>
      failSafely(() =>
        database.$transaction(async (transaction) => {
          const updated = await transaction.order.updateMany({
            where: { id: orderId, status: "SENDING" },
            data: { status: "SEND_ERROR", updatedAt: changedAt },
          });
          if (updated.count !== 1) return false;
          await transaction.orderStatusChange.create({
            data: {
              orderId,
              fromStatus: "SENDING",
              toStatus: "SEND_ERROR",
              changedByUserId,
              changedAt,
            },
          });
          return true;
        }),
      ),

    // The order and its first status change are saved together (RN-12).
    createDraft: (draft) =>
      failSafely(() =>
        database.$transaction(async (transaction) => {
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
        }),
      ),
  };
}
