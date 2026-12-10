import type { Database } from "../../shared/database/create-database.js";
import { billedReceivables } from "../../shared/database/billed-receivables.js";
import { Prisma } from "../../shared/database/generated/client.js";
import { sellerAtIssue } from "../../shared/database/seller-at-issue.js";
import { HttpProblem } from "../../shared/http/problem.js";
import { databaseDateToIsoDay } from "../../shared/time/business-date.js";
import type {
  CustomerReads,
  CustomerSummary,
  CustomersRepository,
} from "./customers.service.js";

const summarySelect = {
  erpCode: true,
  companyName: true,
  cnpj: true,
  city: true,
  state: true,
  sellerCode: true,
  status: true,
} as const;

const summaryColumns = Prisma.sql`
  c.erp_code AS "erpCode", c.company_name AS "companyName", c.cnpj,
  c.city, c.state, c.seller_code AS "sellerCode", c.status`;

function sellerPortfolio(seller: string): Prisma.Sql {
  return Prisma.sql`(
    c.seller_code = ${seller}
    OR EXISTS (
      SELECT 1
        FROM customer_seller_changes x
       WHERE x.customer_code = c.erp_code
         AND x.previous_seller_code = ${seller}
    )
  )`;
}

function toSummary(customer: {
  erpCode: string;
  companyName: string;
  cnpj: string;
  city: string;
  state: string;
  sellerCode: string;
  status: CustomerSummary["status"];
}): CustomerSummary {
  return {
    code: customer.erpCode,
    companyName: customer.companyName,
    cnpj: customer.cnpj,
    city: customer.city,
    state: customer.state,
    seller: customer.sellerCode,
    status: customer.status,
  };
}

class CustomersStorageError extends Error {
  override readonly name = "CustomersStorageError";

  constructor() {
    super("Customer data could not be read.");
  }
}

// A database error message can carry the values of the query (a company name,
// a CNPJ), and the shared error handler logs it. Rethrow a generic error with
// no message of the original and no cause.
async function readOrFail<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new CustomersStorageError();
  }
}

function createCustomerReads(
  database: Prisma.TransactionClient,
): CustomerReads {
  const reads: CustomerReads = {
    async findSellerCode(userId) {
      const user = await database.user.findUnique({
        where: { id: userId },
        select: { sellerCode: true },
      });
      return user?.sellerCode ?? null;
    },

    async listCustomers(portfolio) {
      const customers =
        portfolio === undefined
          ? await database.customer.findMany({ select: summarySelect })
          : await database.$queryRaw<
              Prisma.CustomerGetPayload<{ select: typeof summarySelect }>[]
            >`
              SELECT ${summaryColumns}
                FROM customers c
               WHERE ${sellerPortfolio(portfolio)}`;
      return customers.map(toSummary);
    },

    async listRecentCustomers(portfolio) {
      const currentPortfolio =
        portfolio === undefined
          ? Prisma.empty
          : Prisma.sql`WHERE c.seller_code = ${portfolio}`;
      const customers = await database.$queryRaw<
        Prisma.CustomerGetPayload<{ select: typeof summarySelect }>[]
      >`
        WITH activity AS (
          SELECT customer_code, issued_on AS day
            FROM (${billedReceivables}) AS billed
          UNION ALL
          SELECT customer_code,
                 ((created_at AT TIME ZONE 'UTC') - INTERVAL '3 hours')::date AS day
            FROM orders
           WHERE status <> 'DRAFT'
        ),
        latest AS (
          SELECT customer_code, MAX(day) AS day
            FROM activity
           GROUP BY customer_code
        )
        SELECT ${summaryColumns}
          FROM customers c
          JOIN latest ON latest.customer_code = c.erp_code
         ${currentPortfolio}
         ORDER BY latest.day DESC, c.erp_code ASC
         LIMIT 5`;
      return customers.map(toSummary);
    },

    async listUnpaidDueDates(customerCodes, portfolio) {
      if (customerCodes.length === 0) return [];

      const currentPortfolio =
        portfolio === undefined
          ? Prisma.empty
          : Prisma.sql`AND c.seller_code = ${portfolio}`;
      const dueDates = await database.$queryRaw<
        { customerCode: string; dueOn: Date }[]
      >`
        SELECT r.customer_code AS "customerCode", r.due_on AS "dueOn"
          FROM receivables r
          JOIN customers c ON c.erp_code = r.customer_code
         WHERE r.customer_code IN (${Prisma.join(customerCodes)})
           AND r.paid_on IS NULL
           ${currentPortfolio}`;
      return dueDates.map(({ customerCode, dueOn }) => ({
        customerCode,
        dueOn: databaseDateToIsoDay(dueOn),
      }));
    },

    async findCustomer(code, portfolio) {
      if (portfolio === undefined) {
        const customer = await database.customer.findFirst({
          where: { erpCode: code },
          select: { ...summarySelect, segment: true, creditLimitCents: true },
        });
        return customer === null
          ? null
          : {
              ...toSummary(customer),
              segment: customer.segment,
              access: "FULL",
              creditLimitCents: customer.creditLimitCents,
            };
      }

      const [customer] = await database.$queryRaw<
        (Prisma.CustomerGetPayload<{ select: typeof summarySelect }> & {
          segment: string;
          isCurrentSeller: boolean;
          creditLimitCents: number | null;
        })[]
      >`
        SELECT ${summaryColumns}, c.segment,
               c.seller_code = ${portfolio} AS "isCurrentSeller",
               CASE WHEN c.seller_code = ${portfolio} THEN c.credit_limit_cents
               END AS "creditLimitCents"
          FROM customers c
         WHERE c.erp_code = ${code}
           AND ${sellerPortfolio(portfolio)}`;
      if (customer === undefined) return null;

      const details = { ...toSummary(customer), segment: customer.segment };
      return customer.isCurrentSeller && customer.creditLimitCents !== null
        ? {
            ...details,
            access: "FULL",
            creditLimitCents: customer.creditLimitCents,
          }
        : { ...details, access: "FORMER_SELLER", creditLimitCents: null };
    },

    async customerExists(code) {
      const count = await database.customer.count({
        where: { erpCode: code },
      });
      return count > 0;
    },

    async listTitles(customerCode, portfolio) {
      const allowed =
        portfolio === undefined
          ? Prisma.empty
          : Prisma.sql`AND (c.seller_code = ${portfolio} OR ${sellerAtIssue({
              customerCode: Prisma.sql`r.customer_code`,
              issuedOn: Prisma.sql`r.issued_on`,
              currentSeller: Prisma.sql`c.seller_code`,
            })} = ${portfolio})`;
      const titles = await database.$queryRaw<
        {
          number: number;
          amountCents: number;
          issuedOn: Date;
          dueOn: Date;
          paidOn: Date | null;
        }[]
      >`
        SELECT r.erp_number AS number, r.amount_cents AS "amountCents",
               r.issued_on AS "issuedOn", r.due_on AS "dueOn", r.paid_on AS "paidOn"
          FROM receivables r
          JOIN customers c ON c.erp_code = r.customer_code
         WHERE r.customer_code = ${customerCode} ${allowed}
         ORDER BY r.issued_on DESC, r.erp_number DESC`;
      return titles.map(({ number, amountCents, issuedOn, dueOn, paidOn }) => ({
        number,
        amountCents,
        issuedOn: databaseDateToIsoDay(issuedOn),
        dueOn: databaseDateToIsoDay(dueOn),
        paidOn: paidOn === null ? null : databaseDateToIsoDay(paidOn),
      }));
    },

    // The ERP status of a receivable can be stale, so only the paid date
    // decides whether it is unpaid.
    async listUnpaidReceivables(customerCode, portfolio) {
      const receivables =
        portfolio === undefined
          ? await database.receivable.findMany({
              where: { customerCode, paidOn: null },
              select: { erpNumber: true, amountCents: true, dueOn: true },
            })
          : await database.$queryRaw<
              {
                erpNumber: number;
                amountCents: number;
                dueOn: Date;
              }[]
            >`
              SELECT r.erp_number AS "erpNumber",
                     r.amount_cents AS "amountCents", r.due_on AS "dueOn"
                FROM receivables r
                JOIN customers c ON c.erp_code = r.customer_code
               WHERE r.customer_code = ${customerCode}
                 AND c.seller_code = ${portfolio}
                 AND r.paid_on IS NULL`;
      return receivables.map((receivable) => ({
        number: receivable.erpNumber,
        amountCents: receivable.amountCents,
        dueOn: databaseDateToIsoDay(receivable.dueOn),
      }));
    },

    // GREATEST ignores a missing side and is null only when both are missing.
    async findDataAsOf(customerCode) {
      const [row] = await database.$queryRaw<{ dataAsOf: Date | null }[]>`
        SELECT GREATEST(
          (SELECT last_succeeded_at FROM erp_sync_status WHERE id = 1),
          (SELECT refreshed_at FROM customer_refreshes
            WHERE customer_code = ${customerCode})
        ) AS "dataAsOf"`;
      return row?.dataAsOf ?? null;
    },
  };

  return {
    findSellerCode: (userId) => readOrFail(() => reads.findSellerCode(userId)),
    listCustomers: (portfolio) =>
      readOrFail(() => reads.listCustomers(portfolio)),
    listRecentCustomers: (portfolio) =>
      readOrFail(() => reads.listRecentCustomers(portfolio)),
    listUnpaidDueDates: (customerCodes, portfolio) =>
      readOrFail(() => reads.listUnpaidDueDates(customerCodes, portfolio)),
    findCustomer: (code, portfolio) =>
      readOrFail(() => reads.findCustomer(code, portfolio)),
    customerExists: (code) => readOrFail(() => reads.customerExists(code)),
    listTitles: (customerCode, portfolio) =>
      readOrFail(() => reads.listTitles(customerCode, portfolio)),
    listUnpaidReceivables: (customerCode, portfolio) =>
      readOrFail(() => reads.listUnpaidReceivables(customerCode, portfolio)),
    findDataAsOf: (customerCode) =>
      readOrFail(() => reads.findDataAsOf(customerCode)),
  };
}

export function createCustomersRepository(
  database: Database,
): CustomersRepository {
  return {
    ...createCustomerReads(database),
    async withRecordSnapshot(read) {
      // A transfer can commit between reads. Authorization and data must share one snapshot.
      try {
        return await database.$transaction(
          (transaction) => read(createCustomerReads(transaction)),
          { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
        );
      } catch (error) {
        if (
          error instanceof HttpProblem ||
          error instanceof CustomersStorageError
        ) {
          throw error;
        }
        throw new CustomersStorageError();
      }
    },
  };
}
