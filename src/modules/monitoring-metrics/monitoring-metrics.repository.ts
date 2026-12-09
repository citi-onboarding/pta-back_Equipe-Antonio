import { billedReceivables } from "../../shared/database/billed-receivables.js";
import type { Database } from "../../shared/database/create-database.js";
import { Prisma } from "../../shared/database/generated/client.js";
import { addMonths } from "../../shared/time/business-date.js";
import {
  type MonitoringMetricsRepository,
  type MonitoringMetricsRows,
  recifeMonthStart,
} from "./monitoring-metrics.service.js";

class MonitoringMetricsStorageError extends Error {
  override readonly name = "MonitoringMetricsStorageError";

  constructor() {
    super("Monitoring metrics could not be read.");
  }
}

/** Days after a contact in which a purchase counts as a return (D-E). */
const RETURN_WINDOW_DAYS = 90;

/** The Recife month of an instant column, as `YYYY-MM`. */
function recifeMonth(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`to_char(${column} AT TIME ZONE 'America/Recife', 'YYYY-MM')`;
}

/** The Recife date of an instant, as `YYYY-MM-DD`, or NULL. */
function recifeDay(instant: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`to_char(${instant} AT TIME ZONE 'America/Recife', 'YYYY-MM-DD')`;
}

type Client = Prisma.TransactionClient;
/** The instants of the asked months: [start, end). */
interface Window {
  start: Date;
  end: Date;
}

async function readPortalOrders(client: Client, { start, end }: Window) {
  // One SENT row per accepted send (RN-14): a retry never adds a second one.
  const rows = await client.$queryRaw<
    { month: string; portal_orders: number }[]
  >`
    SELECT ${recifeMonth(Prisma.sql`changed_at`)} AS month,
           COUNT(DISTINCT order_id)::int AS portal_orders
      FROM order_status_changes
     WHERE to_status = 'SENT'
       AND changed_at >= ${start} AND changed_at < ${end}
     GROUP BY 1
     ORDER BY 1`;
  return rows.map((row) => ({
    month: row.month,
    portalOrders: row.portal_orders,
  }));
}

async function readCredit(client: Client, { start, end }: Window) {
  // Decisions are the identified finance transitions, attributed to the
  // decider's current role.
  const rows = await client.$queryRaw<
    {
      month: string;
      blocked_orders: number;
      approved_by_finance: number;
      rejected_by_finance: number;
      approved_by_manager: number;
      rejected_by_manager: number;
      decided_orders: number;
    }[]
  >`
    SELECT e.month,
           COUNT(DISTINCT e.order_id) FILTER (WHERE NOT e.decision)::int
             AS blocked_orders,
           COUNT(*) FILTER (WHERE e.decision AND e.to_status = 'APPROVED'
                              AND e.role = 'FINANCE')::int AS approved_by_finance,
           COUNT(*) FILTER (WHERE e.decision AND e.to_status = 'REJECTED'
                              AND e.role = 'FINANCE')::int AS rejected_by_finance,
           COUNT(*) FILTER (WHERE e.decision AND e.to_status = 'APPROVED'
                              AND e.role = 'MANAGER')::int AS approved_by_manager,
           COUNT(*) FILTER (WHERE e.decision AND e.to_status = 'REJECTED'
                              AND e.role = 'MANAGER')::int AS rejected_by_manager,
           COUNT(DISTINCT e.order_id) FILTER (WHERE e.decision)::int
             AS decided_orders
      FROM (
            SELECT ${recifeMonth(Prisma.sql`s.changed_at`)} AS month,
                   s.order_id,
                   s.to_status::text AS to_status,
                   u.role::text AS role,
                   s.to_status <> 'CREDIT_BLOCKED' AS decision
              FROM order_status_changes s
              JOIN users u ON u.id = s.changed_by_user_id
             WHERE s.changed_at >= ${start} AND s.changed_at < ${end}
               AND (s.to_status = 'CREDIT_BLOCKED'
                    OR (s.from_status = 'AWAITING_FINANCE'
                        AND s.to_status IN ('APPROVED', 'REJECTED')))
           ) e
     GROUP BY e.month
     ORDER BY e.month`;
  return rows.map((row) => ({
    month: row.month,
    blockedOrders: row.blocked_orders,
    approvedByFinance: row.approved_by_finance,
    rejectedByFinance: row.rejected_by_finance,
    approvedByManager: row.approved_by_manager,
    rejectedByManager: row.rejected_by_manager,
    decidedOrders: row.decided_orders,
  }));
}

async function readChurnContacts(
  client: Client,
  { start, end }: Window,
  today: string,
) {
  // The first contact of each customer in the month; a return is a billed
  // title issued on a later Recife date, within the window, up to today.
  // A purchase after the contact, never one caused by it.
  const rows = await client.$queryRaw<
    {
      month: string;
      contacted_customers: number;
      returned_customers: number;
      still_observing: number;
    }[]
  >`
    WITH first_contacts AS (
      SELECT c.month, c.customer_code, MIN(c.contact_day) AS contact_day
        FROM (
              SELECT ${recifeMonth(Prisma.sql`contacted_at`)} AS month,
                     customer_code,
                     (contacted_at AT TIME ZONE 'America/Recife')::date
                       AS contact_day
                FROM churn_contacts
               WHERE contacted_at >= ${start} AND contacted_at < ${end}
             ) c
       GROUP BY c.month, c.customer_code
    ),
    outcomes AS (
      SELECT f.month,
             f.contact_day,
             EXISTS (
               SELECT 1
                 FROM (${billedReceivables}) t
                WHERE t.customer_code = f.customer_code
                  AND t.issued_on > f.contact_day
                  AND t.issued_on <= f.contact_day + ${RETURN_WINDOW_DAYS}::int
                  AND t.issued_on <= ${today}::date
             ) AS returned
        FROM first_contacts f
    )
    SELECT month,
           COUNT(*)::int AS contacted_customers,
           COUNT(*) FILTER (WHERE returned)::int AS returned_customers,
           COUNT(*) FILTER (
             WHERE NOT returned
               AND contact_day + ${RETURN_WINDOW_DAYS}::int >= ${today}::date
           )::int AS still_observing
      FROM outcomes
     GROUP BY month
     ORDER BY month`;
  return rows.map((row) => ({
    month: row.month,
    contactedCustomers: row.contacted_customers,
    returnedCustomers: row.returned_customers,
    stillObserving: row.still_observing,
  }));
}

/**
 * PDF orders whose first exit from draft is in the month (D-D): each extracted
 * line with a product holds 2 fields; its product missing from the order
 * corrects 2, a different quantity corrects 1. Compared at read time, so only
 * counts leave the database.
 */
async function readOrderCorrections(client: Client, { start, end }: Window) {
  const rows = await client.$queryRaw<
    {
      month: string;
      order_drafts: number;
      order_fields_extracted: number;
      order_fields_corrected: number;
    }[]
  >`
    WITH left_draft AS (
      SELECT s.order_id, MIN(s.changed_at) AS left_at
        FROM order_status_changes s
        JOIN order_imports i ON i.order_id = s.order_id
       WHERE s.from_status = 'DRAFT'
       GROUP BY s.order_id
    ),
    measured AS (
      SELECT order_id, ${recifeMonth(Prisma.sql`left_at`)} AS month
        FROM left_draft
       WHERE left_at >= ${start} AND left_at < ${end}
    ),
    line_fields AS (
      SELECT l.order_id,
             COUNT(*)::int * 2 AS extracted,
             SUM(CASE
                   WHEN item.order_id IS NULL THEN 2
                   WHEN item.quantity IS DISTINCT FROM l.quantity THEN 1
                   ELSE 0
                 END)::int AS corrected
        FROM order_import_lines l
        LEFT JOIN order_items item
               ON item.order_id = l.order_id
              AND item.product_code = l.product_code
       WHERE l.product_code IS NOT NULL
         AND l.order_id IN (SELECT order_id FROM measured)
       GROUP BY l.order_id
    )
    SELECT m.month,
           COUNT(*)::int AS order_drafts,
           COALESCE(SUM(f.extracted), 0)::int AS order_fields_extracted,
           COALESCE(SUM(f.corrected), 0)::int AS order_fields_corrected
      FROM measured m
      LEFT JOIN line_fields f ON f.order_id = m.order_id
     GROUP BY m.month
     ORDER BY m.month`;
  return rows.map((row) => ({
    month: row.month,
    orderDrafts: row.order_drafts,
    orderFieldsExtracted: row.order_fields_extracted,
    orderFieldsCorrected: row.order_fields_corrected,
  }));
}

/**
 * Contract proposals confirmed in the month: measured when the confirmation
 * recorded its count of corrected fields, not measured before that existed.
 */
async function readContractCorrections(client: Client, { start, end }: Window) {
  const rows = await client.$queryRaw<
    {
      month: string;
      contracts_measured: number;
      contract_fields_corrected: number;
      contracts_not_measured: number;
    }[]
  >`
    SELECT ${recifeMonth(Prisma.sql`decided_at`)} AS month,
           COUNT(corrected_fields)::int AS contracts_measured,
           COALESCE(SUM(corrected_fields), 0)::int AS contract_fields_corrected,
           COUNT(*) FILTER (WHERE corrected_fields IS NULL)::int
             AS contracts_not_measured
      FROM contract_proposals
     WHERE status = 'confirmed'
       AND decided_at >= ${start} AND decided_at < ${end}
     GROUP BY 1
     ORDER BY 1`;
  return rows.map((row) => ({
    month: row.month,
    contractsMeasured: row.contracts_measured,
    contractFieldsCorrected: row.contract_fields_corrected,
    contractsNotMeasured: row.contracts_not_measured,
  }));
}

/** The Recife date of the first record of each source; no past is rebuilt. */
async function readMeasuredSince(client: Client) {
  const [row] = await client.$queryRaw<
    {
      orders: string | null;
      order_imports: string | null;
      contract_corrections: string | null;
      churn_contacts: string | null;
    }[]
  >`
    SELECT
      (SELECT ${recifeDay(Prisma.sql`MIN(created_at)`)} FROM orders)
        AS orders,
      (SELECT ${recifeDay(Prisma.sql`MIN(claimed_at)`)} FROM order_imports)
        AS order_imports,
      (SELECT ${recifeDay(Prisma.sql`MIN(decided_at)`)}
         FROM contract_proposals
        WHERE status = 'confirmed' AND corrected_fields IS NOT NULL)
        AS contract_corrections,
      (SELECT ${recifeDay(Prisma.sql`MIN(contacted_at)`)} FROM churn_contacts)
        AS churn_contacts`;
  return {
    orders: row?.orders ?? null,
    orderImports: row?.order_imports ?? null,
    contractCorrections: row?.contract_corrections ?? null,
    churnContacts: row?.churn_contacts ?? null,
  };
}

/** The ERP order count per month, as the sync wrote it (S3-19, D-A). */
async function readErpMonthCounts(client: Client, { start, end }: Window) {
  const rows = await client.$queryRaw<
    {
      month: string;
      orders: number;
      with_portal_reference: number;
      reason: string | null;
    }[]
  >`
    SELECT to_char(month, 'YYYY-MM') AS month, orders, with_portal_reference,
           reason
      FROM erp_order_month_counts
     WHERE month >= (${start} AT TIME ZONE 'America/Recife')::date
       AND month < (${end} AT TIME ZONE 'America/Recife')::date`;
  return rows.map((row) => ({
    month: row.month,
    orders: row.orders,
    withPortalReference: row.with_portal_reference,
    reason:
      row.reason === "erp_order_date_missing"
        ? ("erp_order_date_missing" as const)
        : row.reason === "erp_order_listing_unordered"
          ? ("erp_order_listing_unordered" as const)
          : null,
  }));
}

/** Where the ERP order count started and how far it has read. */
async function readErpCountState(client: Client) {
  return client.erpOrderCountState.findUnique({
    where: { id: 1 },
    select: { countingStartedAt: true, countedThrough: true },
  });
}

/** The finance queue now: a snapshot, never attributed to a month. */
async function readPendingFinance(client: Client): Promise<number> {
  const [row] = await client.$queryRaw<{ pending: number }[]>`
    SELECT COUNT(*)::int AS pending
      FROM orders
     WHERE status = 'AWAITING_FINANCE'`;
  return row?.pending ?? 0;
}

/** The last successful synchronization round, the age of the ERP copy. */
async function readLastErpSync(client: Client): Promise<Date | null> {
  const [row] = await client.$queryRaw<{ last_succeeded_at: Date | null }[]>`
    SELECT last_succeeded_at FROM erp_sync_status WHERE id = 1`;
  return row?.last_succeeded_at ?? null;
}

export function createMonitoringMetricsRepository(
  database: Database,
): MonitoringMetricsRepository {
  return {
    async readMetrics({ from, to, today }): Promise<MonitoringMetricsRows> {
      const window = {
        start: recifeMonthStart(from),
        end: recifeMonthStart(addMonths(to, 1)),
      };
      try {
        // One snapshot, so the blocks agree with each other.
        return await database.$transaction(
          async (client) => ({
            portalOrders: await readPortalOrders(client, window),
            erpMonthCounts: await readErpMonthCounts(client, window),
            erpCountState: await readErpCountState(client),
            credit: await readCredit(client, window),
            orderCorrections: await readOrderCorrections(client, window),
            contractCorrections: await readContractCorrections(client, window),
            churnContacts: await readChurnContacts(client, window, today),
            pendingFinanceNow: await readPendingFinance(client),
            lastErpSyncAt: await readLastErpSync(client),
            measuredSince: await readMeasuredSince(client),
          }),
          { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
        );
      } catch {
        // A database message can carry query values; none leaves this module.
        throw new MonitoringMetricsStorageError();
      }
    },
  };
}
