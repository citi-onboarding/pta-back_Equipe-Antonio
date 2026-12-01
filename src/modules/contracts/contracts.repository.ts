import type { Database } from "../../shared/database/create-database.js";
import { databaseDateToIsoDay } from "../../shared/time/business-date.js";
import type { ContractsRepository } from "./contracts.service.js";

class ContractsStorageError extends Error {
  override readonly name = "ContractsStorageError";

  constructor() {
    super("Contract data could not be read.");
  }
}

// A database error message can carry values of the query (a company name or a
// contract number), and the shared error handler logs it. Rethrow a generic
// error with no message of the original and no cause.
async function readOrFail<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new ContractsStorageError();
  }
}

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
