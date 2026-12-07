import type { Database } from "../../shared/database/create-database.js";
import { databaseDateToIsoDay } from "../../shared/time/business-date.js";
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
    listContracts: () =>
      readOrFail(async () => {
        const contracts = await database.contract.findMany({
          select: {
            number: true,
            endsOn: true,
            noticeDays: true,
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
          autoRenewal: contract.autoRenewal,
          hasAmendment: contract.hasAmendment,
        }));
      }),
  };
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
