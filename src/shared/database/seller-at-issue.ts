import { Prisma } from "./generated/client.js";

export function sellerAtIssue({
  customerCode,
  issuedOn,
  currentSeller,
}: {
  customerCode: Prisma.Sql;
  issuedOn: Prisma.Sql;
  currentSeller: Prisma.Sql;
}): Prisma.Sql {
  return Prisma.sql`COALESCE(
    (
      SELECT x.new_seller_code
        FROM customer_seller_changes x
       WHERE x.customer_code = ${customerCode}
         AND ((x.erp_changed_at AT TIME ZONE 'UTC') - INTERVAL '3 hours')::date <= ${issuedOn}
       ORDER BY x.erp_changed_at DESC, x.detected_at DESC, x.id DESC
       LIMIT 1
    ),
    (
      SELECT x.previous_seller_code
        FROM customer_seller_changes x
       WHERE x.customer_code = ${customerCode}
       ORDER BY x.erp_changed_at, x.detected_at, x.id
       LIMIT 1
    ),
    ${currentSeller}
  )`;
}
