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

// ADR-0019: the statuses of an order handed off that the ERP may not have
// billed yet. The submission decision and the finance queue sum the same ones.
export const inTransitStatuses = Prisma.sql`('SENDING', 'SENT', 'APPROVED', 'SEND_ERROR')`;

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
