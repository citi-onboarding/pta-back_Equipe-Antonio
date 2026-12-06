import type { Database } from "../../shared/database/create-database.js";
import { Prisma } from "../../shared/database/generated/client.js";
import { sellerAtIssue } from "../../shared/database/seller-at-issue.js";
import { ERP_RECEIVABLES_START } from "../../shared/erp/erp-receivables-start.js";
import type { MonthBounds } from "../../shared/time/business-date.js";
import {
  type CategoryShareRow,
  exactInteger,
  HISTORY_RECEIVABLES_FILE,
  type MonthRevenueRow,
  type OverdueRow,
  type RevenueRow,
  type SalesDashboardRepository,
  type SellerRevenueRow,
} from "./sales-dashboard.service.js";

/**
 * The receivables that count as revenue, shared by every revenue query so the
 * week and the month apply one rule.
 * - RN-17: spreadsheet titles before the ERP start, ERP titles from it.
 * - A spreadsheet title whose number and customer the ERP holds in its own
 *   period is left out, so each title counts once and the ERP prevails
 *   (RN-09); a number reused for another customer keeps both titles.
 * - The inner join leaves out receivables whose customer is not copied yet and
 *   attributes each one to the customer's current state.
 * - Every title, from the spreadsheet or the ERP, counts for the seller of its
 *   Recife issue date (S2-21, ADR-0023): the recorded seller transfers decide,
 *   and a customer without a recorded transfer keeps its current seller.
 * Columns: number, amount_cents, issued_on, history_order_number (the
 * spreadsheet order, NULL for ERP titles), seller and state.
 */
const revenueReceivables = Prisma.sql`
  SELECT r.number, r.amount_cents, r.issued_on, r.history_order_number,
         ${sellerAtIssue({
           customerCode: Prisma.sql`r.customer_code`,
           issuedOn: Prisma.sql`r.issued_on`,
           currentSeller: Prisma.sql`c.seller_code`,
         })} AS seller,
         c.state AS state
    FROM (
          SELECT e.erp_number AS number, e.customer_code, e.amount_cents,
                 e.issued_on, NULL::text AS history_order_number
            FROM receivables e
           WHERE e.issued_on >= ${ERP_RECEIVABLES_START}::date
          UNION ALL
          SELECT h.number, h.customer_code, h.amount_cents,
                 h.issued_on, h.order_number AS history_order_number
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
    JOIN customers c ON c.erp_code = r.customer_code`;

async function readSellerRows(
  client: Prisma.TransactionClient,
  { start, end }: MonthBounds,
): Promise<SellerRevenueRow[]> {
  const rows = await client.$queryRaw<
    { seller: string; total_cents: bigint }[]
  >`
    SELECT r.seller,
           SUM(r.amount_cents)::bigint AS total_cents
      FROM (${revenueReceivables}) r
     WHERE r.issued_on BETWEEN ${start}::date AND ${end}::date
     GROUP BY r.seller`;
  return rows.map((row): SellerRevenueRow => ({
    seller: row.seller,
    totalCents: exactInteger(row.total_cents),
  }));
}

async function readCategoryRows(
  client: Prisma.TransactionClient,
  { start, end }: MonthBounds,
): Promise<CategoryShareRow[]> {
  // Spreadsheet order items per category; a product missing from the local
  // copy groups under a NULL category, and a receivable without items gets
  // one row with a NULL category and zero item cents.
  const rows = await client.$queryRaw<
    {
      number: number;
      amount_cents: number;
      category: string | null;
      item_cents: bigint;
    }[]
  >`
    SELECT r.number,
           r.amount_cents,
           i.category,
           COALESCE(i.item_cents, 0)::bigint AS item_cents
      FROM (${revenueReceivables}) r
      LEFT JOIN (
            SELECT oi.order_number,
                   p.category,
                   SUM(oi.total_cents)::bigint AS item_cents
              FROM history_order_items oi
              LEFT JOIN products p ON p.erp_code = oi.product_code
             GROUP BY oi.order_number, p.category
           ) i ON i.order_number = r.history_order_number
     WHERE r.issued_on BETWEEN ${start}::date AND ${end}::date`;
  return rows.map((row): CategoryShareRow => ({
    number: row.number,
    amountCents: row.amount_cents,
    category: row.category,
    itemCents: exactInteger(row.item_cents),
  }));
}

export function createSalesDashboardRepository(
  database: Database,
): SalesDashboardRepository {
  return {
    async readWeeklyRevenue({ week, previousWeek }) {
      const rows = await database.$queryRaw<
        {
          seller: string;
          state: string;
          total_cents: bigint;
          previous_total_cents: bigint;
        }[]
      >`
        SELECT r.seller,
               r.state,
               COALESCE(SUM(r.amount_cents) FILTER (
                 WHERE r.issued_on BETWEEN ${week.start}::date AND ${week.end}::date
               ), 0)::bigint AS total_cents,
               COALESCE(SUM(r.amount_cents) FILTER (
                 WHERE r.issued_on BETWEEN ${previousWeek.start}::date AND ${previousWeek.end}::date
               ), 0)::bigint AS previous_total_cents
          FROM (${revenueReceivables}) r
         WHERE r.issued_on BETWEEN ${previousWeek.start}::date AND ${week.end}::date
         GROUP BY r.seller, r.state`;
      return rows.map((row): RevenueRow => ({
        seller: row.seller,
        state: row.state,
        totalCents: exactInteger(row.total_cents),
        previousTotalCents: exactInteger(row.previous_total_cents),
      }));
    },
    async readMonthlyRevenue({ start, end }) {
      const rows = await database.$queryRaw<
        { month: string; total_cents: bigint }[]
      >`
        SELECT to_char(r.issued_on, 'YYYY-MM') AS month,
               SUM(r.amount_cents)::bigint AS total_cents
          FROM (${revenueReceivables}) r
         WHERE r.issued_on BETWEEN ${start}::date AND ${end}::date
         GROUP BY 1`;
      return rows.map((row): MonthRevenueRow => ({
        month: row.month,
        totalCents: exactInteger(row.total_cents),
      }));
    },
    async readMonthDetail(period, { categories }) {
      if (!categories)
        return {
          sellers: await readSellerRows(database, period),
          shares: null,
        };
      // One snapshot for both reads: PostgreSQL takes it at the first query,
      // so a load that commits in between reaches neither breakdown.
      return database.$transaction(
        async (client) => ({
          sellers: await readSellerRows(client, period),
          shares: await readCategoryRows(client, period),
        }),
        { isolationLevel: "RepeatableRead" },
      );
    },
    async readHistoryPending() {
      // The latest completed load is the one with the highest id, the choice
      // of the history load report (S2-11). Only the pending lines of the
      // receivables file are pending titles.
      const [row] = await database.$queryRaw<{ pending: bigint }[]>`
        SELECT COALESCE(SUM(k.pending), 0)::bigint AS pending
          FROM (
                SELECT s.id
                  FROM sync_runs s
                 WHERE s.kind = 'history_load'
                   AND s.result = 'completed'
                 ORDER BY s.id DESC
                 LIMIT 1
               ) latest
          LEFT JOIN history_load_counts k
                 ON k.run_id = latest.id
                AND k.source_file = ${HISTORY_RECEIVABLES_FILE}
         GROUP BY latest.id`;
      return row === undefined ? null : exactInteger(row.pending);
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
