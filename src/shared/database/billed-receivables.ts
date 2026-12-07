import { ERP_RECEIVABLES_START } from "../erp/erp-receivables-start.js";
import { Prisma } from "./generated/client.js";

/**
 * Every billed title, each one once (RN-17).
 * - Spreadsheet titles before the ERP start, ERP titles from it.
 * - A spreadsheet title whose number and customer the ERP holds in its own
 *   period is left out, so the ERP prevails (RN-09); a number reused for
 *   another customer keeps both titles.
 * Columns: number, customer_code, amount_cents, issued_on and
 * history_order_number (the spreadsheet order, NULL for ERP titles).
 */
export const billedReceivables = Prisma.sql`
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
         )`;
