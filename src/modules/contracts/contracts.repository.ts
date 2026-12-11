import type { Database } from "../../shared/database/create-database.js";
import {
  databaseDateToIsoDay,
  type CivilDate,
} from "../../shared/time/business-date.js";
import type {
  ContractImportRow,
  ContractsImportRepository,
} from "./contracts.import.js";
import type { ContractsRepository } from "./contracts.service.js";

class ContractsStorageError extends Error {
  override readonly name = "ContractsStorageError";

  constructor(action: "read" | "write") {
    super(
      `Contract data could not be ${action === "read" ? "read" : "written"}.`,
    );
  }
}

// A database error message can carry values of the query (a company name or a
// contract number), and the shared error handler logs it. Rethrow a generic
// error with no message of the original and no cause.
async function guarded<T>(
  action: "read" | "write",
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch {
    throw new ContractsStorageError(action);
  }
}

const readOrFail = <T>(read: () => Promise<T>) => guarded("read", read);
const writeOrFail = <T>(write: () => Promise<T>) => guarded("write", write);

export function createContractsRepository(
  database: Database,
): ContractsRepository {
  return {
    listContracts: (activeFromOrBefore) =>
      readOrFail(async () => {
        const contracts = await database.contract.findMany({
          ...(activeFromOrBefore && {
            where: {
              startsOn: { lte: new Date(`${activeFromOrBefore}T00:00:00Z`) },
            },
          }),
          select: {
            number: true,
            endsOn: true,
            noticeDays: true,
            minimumMonthlyCents: true,
            autoRenewal: true,
            hasAmendment: true,
            customer: { select: { erpCode: true, companyName: true } },
          },
        });
        return contracts.map((contract) => ({
          number: contract.number,
          customer: {
            code: contract.customer.erpCode,
            companyName: contract.customer.companyName,
          },
          endsOn: databaseDateToIsoDay(contract.endsOn),
          noticeDays: contract.noticeDays,
          minimumMonthlyCents: contract.minimumMonthlyCents,
          autoRenewal: contract.autoRenewal,
          hasAmendment: contract.hasAmendment,
        }));
      }),
  };
}

export function listSellerContracts(
  database: Database,
  sellerUserId: string,
  activeFromOrBefore: CivilDate,
) {
  return readOrFail(async () => {
    const rows = await database.$queryRaw<
      {
        number: string;
        endsOn: Date;
        noticeDays: number;
        minimumMonthlyCents: number;
        autoRenewal: boolean;
        hasAmendment: boolean;
        code: string;
        companyName: string;
      }[]
    >`
      SELECT ct.number, ct.ends_on AS "endsOn", ct.notice_days AS "noticeDays",
             ct.minimum_monthly_cents AS "minimumMonthlyCents",
             ct.auto_renewal AS "autoRenewal", ct.has_amendment AS "hasAmendment",
             c.erp_code AS code, c.company_name AS "companyName"
      FROM contracts ct
      JOIN customers c ON c.erp_code = ct.customer_code
      JOIN users u ON u.id = ${sellerUserId}::uuid AND u.seller_code = c.seller_code
      WHERE u.role = 'SELLER' AND u.seller_code !~ '^[[:space:]]*$'
        AND ct.starts_on <= ${activeFromOrBefore}::date
    `;
    return rows.map(({ code, companyName, endsOn, ...row }) => ({
      ...row,
      customer: { code, companyName },
      endsOn: databaseDateToIsoDay(endsOn),
    }));
  });
}

function toStoredContract(row: ContractImportRow) {
  return {
    ...row,
    startsOn: new Date(`${row.startsOn}T00:00:00Z`),
    endsOn: new Date(`${row.endsOn}T00:00:00Z`),
  };
}

export function createContractsImportRepository(
  database: Database,
): ContractsImportRepository {
  return {
    findExistingCustomerCodes: (codes) =>
      readOrFail(async () => {
        const customers = await database.customer.findMany({
          where: { erpCode: { in: codes } },
          select: { erpCode: true },
        });
        return customers.map((customer) => customer.erpCode);
      }),

    // One transaction: either every row is written or none is.
    upsertContracts: (rows) =>
      writeOrFail(async () => {
        return database.$transaction(async (transaction) => {
          await transaction.$executeRaw`SELECT pg_advisory_xact_lock(1158080903)`;
          const confirmed = await transaction.contractProposal.count({
            where: { status: "confirmed" },
          });
          if (confirmed > 0) return "confirmed_proposal" as const;
          for (const row of rows) {
            const { number, ...fields } = toStoredContract(row);
            await transaction.contract.upsert({
              where: { number },
              create: { number, ...fields },
              update: fields,
            });
          }
          return "written" as const;
        });
      }),
  };
}
