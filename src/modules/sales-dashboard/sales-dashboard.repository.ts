import type { Database } from "../../shared/database/create-database.js";
import { Prisma } from "../../shared/database/generated/client.js";
import type {
  OverdueRow,
  RevenueRow,
  SalesDashboardRepository,
} from "./sales-dashboard.service.js";

function toCents(value: bigint): number {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents))
    throw new RangeError("A revenue sum exceeds the safe integer range.");
  return cents;
}

export function createSalesDashboardRepository(
  database: Database,
): SalesDashboardRepository {
  return {
    async readWeeklyRevenue({ week, previousWeek }) {
      // The inner join leaves out receivables whose customer is not copied yet.
      const rows = await database.$queryRaw<
        {
          seller: string;
          state: string;
          total_cents: bigint;
          previous_total_cents: bigint;
        }[]
      >`
        SELECT c.seller_code AS seller,
               c.state AS state,
               COALESCE(SUM(r.amount_cents) FILTER (
                 WHERE r.issued_on BETWEEN ${week.start}::date AND ${week.end}::date
               ), 0)::bigint AS total_cents,
               COALESCE(SUM(r.amount_cents) FILTER (
                 WHERE r.issued_on BETWEEN ${previousWeek.start}::date AND ${previousWeek.end}::date
               ), 0)::bigint AS previous_total_cents
          FROM receivables r
          JOIN customers c ON c.erp_code = r.customer_code
         WHERE r.issued_on BETWEEN ${previousWeek.start}::date AND ${week.end}::date
         GROUP BY c.seller_code, c.state`;
      return rows.map((row): RevenueRow => ({
        seller: row.seller,
        state: row.state,
        totalCents: toCents(row.total_cents),
        previousTotalCents: toCents(row.previous_total_cents),
      }));
    },
    async readOverdueReceivables({ asOf, sellerUserId }) {
      // A user without a seller code matches no customer, so the list is empty.
      const portfolio =
        sellerUserId === undefined
          ? Prisma.empty
          : Prisma.sql`AND c.seller_code = (
              SELECT u.seller_code FROM users u WHERE u.id = ${sellerUserId}::uuid
            )`;
      return database.$queryRaw<OverdueRow[]>`
        SELECT c.erp_code AS "customerCode",
               c.company_name AS "companyName",
               c.seller_code AS seller,
               c.state AS state,
               r.erp_number AS number,
               r.amount_cents AS "amountCents",
               to_char(r.due_on, 'YYYY-MM-DD') AS "dueOn"
          FROM receivables r
          JOIN customers c ON c.erp_code = r.customer_code
         WHERE r.paid_on IS NULL
           AND r.due_on < ${asOf}::date
           ${portfolio}`;
    },
  };
}
