import { billedReceivables } from "../../shared/database/billed-receivables.js";
import type { Database } from "../../shared/database/create-database.js";
import { exactInteger } from "../../shared/database/exact-integer.js";
import { Prisma } from "../../shared/database/generated/client.js";
import type { ChurnScoresImportRepository } from "./churn-risk.import.js";
import type {
  ChurnCustomerRow,
  ChurnRiskRepository,
} from "./churn-risk.service.js";

class ChurnRiskStorageError extends Error {
  override readonly name = "ChurnRiskStorageError";

  constructor(action: "read" | "written") {
    super(`Churn risk data could not be ${action}.`);
  }
}

// A database error message can carry values of the query (a customer code or a
// company name), and the shared error handler logs it. Rethrow a generic error
// with no message of the original and no cause.
async function guarded<T>(
  action: "read" | "written",
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch {
    throw new ChurnRiskStorageError(action);
  }
}

// The customer columns are all NULL on the one row returned when no customer
// matches, which carries only the model date.
interface RiskRow {
  model_scored_on: string | null;
  customer_code: string | null;
  company_name: string;
  seller_code: string;
  segment: string;
  last_purchase_on: string | null;
  revenue_cents: bigint;
  contacted_at: Date | null;
  band: "high" | "medium" | "low" | null;
  main_reason: string | null;
}

function toCustomer(row: RiskRow, customerCode: string): ChurnCustomerRow {
  return {
    customerCode,
    companyName: row.company_name,
    seller: row.seller_code,
    segment: row.segment,
    lastPurchaseOn: row.last_purchase_on,
    revenue12mCents: exactInteger(row.revenue_cents),
    contactedAt: row.contacted_at,
    score:
      row.band === null || row.main_reason === null
        ? null
        : { band: row.band, mainReason: row.main_reason },
  };
}

/**
 * RN-08, applied inside each statement: a seller reaches only the customers
 * currently under the own seller code. A user without a code matches nothing.
 */
function portfolioOf(sellerUserId: string | undefined): Prisma.Sql {
  if (sellerUserId === undefined) return Prisma.empty;
  return Prisma.sql`AND c.seller_code = (
    SELECT u.seller_code FROM users u WHERE u.id = ${sellerUserId}::uuid
  )`;
}

export function createChurnRiskRepository(
  database: Database,
): ChurnRiskRepository {
  return {
    readRisk: ({ asOf, sellerUserId, seller, segment }) =>
      guarded("read", async () => {
        const bySeller =
          seller === undefined
            ? Prisma.empty
            : Prisma.sql`AND c.seller_code = ${seller}`;
        const bySegment =
          segment === undefined
            ? Prisma.empty
            : Prisma.sql`AND c.segment = ${segment}`;
        // One statement, so an import committing meanwhile cannot mix the
        // model date of one set with the scores of another.
        const rows = await database.$queryRaw<RiskRow[]>`
          WITH model AS (
            SELECT to_char(MAX(scored_on), 'YYYY-MM-DD') AS model_scored_on
              FROM churn_scores
          ),
          billed AS (
            SELECT r.customer_code,
                   MAX(r.issued_on) AS last_issued_on,
                   SUM(r.amount_cents) FILTER (
                     WHERE r.issued_on > ${asOf}::date - INTERVAL '1 year'
                   ) AS revenue_cents
              FROM (${billedReceivables}) r
             WHERE r.issued_on <= ${asOf}::date
             GROUP BY r.customer_code
          ),
          contacted AS (
            SELECT customer_code, MAX(contacted_at) AS contacted_at
              FROM churn_contacts
             WHERE cleared_at IS NULL
             GROUP BY customer_code
          ),
          listed AS (
            SELECT c.erp_code AS customer_code,
                   c.company_name,
                   c.seller_code,
                   c.segment,
                   to_char(b.last_issued_on, 'YYYY-MM-DD') AS last_purchase_on,
                   COALESCE(b.revenue_cents, 0)::bigint AS revenue_cents,
                   k.contacted_at,
                   s.band,
                   s.main_reason
              FROM customers c
              LEFT JOIN billed b ON b.customer_code = c.erp_code
              LEFT JOIN contacted k ON k.customer_code = c.erp_code
              LEFT JOIN churn_scores s ON s.customer_code = c.erp_code
             WHERE c.status = 'ATIVO'
               ${portfolioOf(sellerUserId)}
               ${bySeller}
               ${bySegment}
          )
          SELECT model.model_scored_on, listed.*
            FROM model
            LEFT JOIN listed ON TRUE`;
        return {
          modelScoredOn: rows[0]?.model_scored_on ?? null,
          customers: rows.flatMap((row) =>
            row.customer_code === null
              ? []
              : [toCustomer(row, row.customer_code)],
          ),
        };
      }),

    // The portfolio check and the write are one statement, so a customer
    // transferred meanwhile cannot slip between them.
    recordContact: ({ customerCode, userId, contactedAt, sellerUserId }) =>
      guarded("written", async () => {
        const inserted = await database.$executeRaw`
          INSERT INTO churn_contacts (customer_code, user_id, contacted_at)
          SELECT c.erp_code, ${userId}::uuid, ${contactedAt}
            FROM customers c
           WHERE c.erp_code = ${customerCode}
             ${portfolioOf(sellerUserId)}`;
        return inserted === 1;
      }),

    // Like the mark, the portfolio check and the clear are one statement. The
    // marks stay stored; only the list stops showing them.
    clearContact: ({ customerCode, userId, clearedAt, sellerUserId }) =>
      guarded("written", async () => {
        const rows = await database.$queryRaw<{ found: boolean }[]>`
          WITH target AS (
            SELECT c.erp_code
              FROM customers c
             WHERE c.erp_code = ${customerCode}
               ${portfolioOf(sellerUserId)}
          ),
          -- Postgres runs a data-modifying WITH even when nothing reads it.
          cleared AS (
            UPDATE churn_contacts k
               SET cleared_at = ${clearedAt}, cleared_by = ${userId}::uuid
              FROM target t
             WHERE k.customer_code = t.erp_code
               AND k.cleared_at IS NULL
          )
          SELECT EXISTS (SELECT 1 FROM target) AS found`;
        return rows[0]?.found === true;
      }),
  };
}

export function createChurnScoresImportRepository(
  database: Database,
): ChurnScoresImportRepository {
  return {
    findExistingCustomerCodes: (codes) =>
      guarded("read", async () => {
        const customers = await database.customer.findMany({
          where: { erpCode: { in: codes } },
          select: { erpCode: true },
        });
        return customers.map((customer) => customer.erpCode);
      }),

    replaceScores: (rows, loadedAt) =>
      guarded("written", async () => {
        await database.$transaction(
          async (client) => {
            // Readers are not blocked; a second writer waits. Without the lock
            // its rows would survive the delete below and mix with these.
            await client.$executeRaw`LOCK TABLE churn_scores IN EXCLUSIVE MODE`;
            await client.churnScore.deleteMany();
            await client.churnScore.createMany({
              data: rows.map((row) => ({
                customerCode: row.customerCode,
                band: row.band,
                mainReason: row.mainReason,
                scoredOn: new Date(`${row.scoredOn}T00:00:00Z`),
                source: "model",
                loadedAt,
              })),
            });
          },
          // Room for a full file and for waiting on another import.
          { timeout: 30_000 },
        );
      }),
  };
}
