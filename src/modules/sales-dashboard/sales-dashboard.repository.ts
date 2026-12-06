import type { Database } from "../../shared/database/create-database.js";
import { Prisma } from "../../shared/database/generated/client.js";
import { sellerAtIssue } from "../../shared/database/seller-at-issue.js";
import {
  ERP_RECEIVABLES_START,
  type OverdueRow,
  type RevenueRow,
  type SalesDashboardRepository,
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
      const erpSeller = sellerAtIssue({
        customerCode: Prisma.sql`r.customer_code`,
        issuedOn: Prisma.sql`r.issued_on`,
        currentSeller: Prisma.sql`c.seller_code`,
      });

      // RN-17: spreadsheet titles before the ERP start, ERP titles from it.
      // A spreadsheet title whose number and customer the ERP holds in its own
      // period is left out, so each title counts once and the ERP prevails
      // (RN-09); a number reused for another customer keeps both titles.
      // The inner join leaves out receivables whose customer is not copied yet.
      const rows = await database.$queryRaw<
        {
          seller: string;
          state: string;
          total_cents: bigint;
          previous_total_cents: bigint;
        }[]
      >`
        SELECT CASE WHEN r.is_erp THEN ${erpSeller} ELSE c.seller_code END AS seller,
               c.state AS state,
               COALESCE(SUM(r.amount_cents) FILTER (
                 WHERE r.issued_on BETWEEN ${week.start}::date AND ${week.end}::date
               ), 0)::bigint AS total_cents,
               COALESCE(SUM(r.amount_cents) FILTER (
                 WHERE r.issued_on BETWEEN ${previousWeek.start}::date AND ${previousWeek.end}::date
               ), 0)::bigint AS previous_total_cents
          FROM (
                SELECT e.customer_code, e.amount_cents, e.issued_on, TRUE AS is_erp
                  FROM receivables e
                 WHERE e.issued_on >= ${ERP_RECEIVABLES_START}::date
                UNION ALL
                SELECT h.customer_code, h.amount_cents, h.issued_on, FALSE AS is_erp
                  FROM history_receivables h
                 WHERE h.issued_on < ${ERP_RECEIVABLES_START}::date
                   AND NOT EXISTS (
                         SELECT 1
                           FROM receivables e
                          WHERE e.erp_number = h.number
                            AND e.customer_code = h.customer_code
                            AND e.issued_on >= ${ERP_RECEIVABLES_START}::date
                       )
               ) r
          JOIN customers c ON c.erp_code = r.customer_code
         WHERE r.issued_on BETWEEN ${previousWeek.start}::date AND ${week.end}::date
         GROUP BY seller, c.state`;
      return rows.map((row): RevenueRow => ({
        seller: row.seller,
        state: row.state,
        totalCents: toCents(row.total_cents),
        previousTotalCents: toCents(row.previous_total_cents),
      }));
    },
    async readEarliestHistoryIssueDate() {
      const [row] = await database.$queryRaw<{ earliest: string | null }[]>`
        SELECT to_char(MIN(h.issued_on), 'YYYY-MM-DD') AS earliest
          FROM history_receivables h`;
      return row?.earliest ?? null;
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
