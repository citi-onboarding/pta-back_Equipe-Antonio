import { Prisma } from "../../shared/database/generated/client.js";

class OrdersStorageError extends Error {
  override readonly name = "OrdersStorageError";

  constructor() {
    super("Order data could not be read or saved.");
  }
}

// A database error message can carry the values of the query (a company name,
// a code), and the shared error handler logs it. Rethrow a generic error with
// no message of the original and no cause, for reads and for writes.
export async function failSafely<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new OrdersStorageError();
  }
}

// ADR-0019: orders handed off that the ERP may not have billed yet.
const inTransitStatuses = Prisma.sql`('SENDING', 'SENT', 'APPROVED', 'SEND_ERROR')`;

type TransitBilling = "synced-receivables" | { erpOrderNumbers: number[] };

export async function sumInTransitCents(
  transaction: Prisma.TransactionClient,
  {
    customerCodes,
    excludeOrderId,
    billedBy,
  }: {
    customerCodes: string[];
    excludeOrderId?: string;
    billedBy: TransitBilling;
  },
): Promise<Map<string, number>> {
  const excludeOrder =
    excludeOrderId === undefined
      ? Prisma.empty
      : Prisma.sql`AND o.id <> ${excludeOrderId}::uuid`;
  // A synchronized title can identify a billed order whether or not it is paid.
  const unbilled =
    billedBy === "synced-receivables"
      ? Prisma.sql`NOT EXISTS (
          SELECT 1 FROM receivables r
          WHERE r.customer_code = o.customer_code
            AND r.erp_order_number = o.erp_order_number
        )`
      : Prisma.sql`(o.erp_order_number IS NULL
          OR o.erp_order_number <> ALL(${billedBy.erpOrderNumbers}::int[]))`;
  const totals = await transaction.$queryRaw<{ code: string; cents: bigint }[]>`
    SELECT o.customer_code AS code, SUM(o.total_cents)::bigint AS cents
    FROM orders o
    WHERE o.customer_code = ANY(${customerCodes}::text[])
      AND o.status IN ${inTransitStatuses}
      ${excludeOrder}
      AND ${unbilled}
    GROUP BY o.customer_code
  `;
  return new Map(totals.map(({ code, cents }) => [code, Number(cents)]));
}

/**
 * The locks of every credit decision, taken after the order row: the creator
 * must still be the seller, and the customer still of that seller. False when
 * either changed.
 */
export async function lockSellerAndCustomer(
  transaction: Prisma.TransactionClient,
  {
    sellerId,
    customerCode,
    sellerCode,
  }: { sellerId: string; customerCode: string; sellerCode: string },
): Promise<boolean> {
  const [seller] = await transaction.$queryRaw<{ id: string }[]>`
    SELECT id FROM users
    WHERE id = ${sellerId}::uuid AND role = 'SELLER'
      AND seller_code = ${sellerCode}
    FOR SHARE
  `;
  // D29: decisions of the same customer queue here. NO KEY UPDATE still lets
  // order inserts and title upserts take their KEY SHARE. The lock is its own
  // statement: a later sum of the orders in transit must start after the wait,
  // or in READ COMMITTED it would miss the order just committed (ADR-0019).
  const [customer] = await transaction.$queryRaw<{ code: string }[]>`
    SELECT erp_code AS code FROM customers
    WHERE erp_code = ${customerCode} AND seller_code = ${sellerCode}
    FOR NO KEY UPDATE
  `;
  return seller !== undefined && customer !== undefined;
}
