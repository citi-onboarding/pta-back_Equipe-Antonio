import type { DocumentTriageCustomers } from "../modules/document-triage/document-triage.service.js";
import type { TriageReadScope } from "../modules/document-triage/document-triage.repository.js";
import type { Database } from "../shared/database/create-database.js";

class TriageCustomerLookupError extends Error {
  constructor() {
    super("Local customer lookup failed.");
  }
}

export function createDocumentTriageCustomers(
  database: Database,
): DocumentTriageCustomers {
  async function permittedSellerCode(scope: TriageReadScope) {
    if (scope.role === "MANAGER") return undefined;
    const user = await database.user.findUnique({
      where: { id: scope.id },
      select: { sellerCode: true },
    });
    return user?.sellerCode ?? null;
  }

  async function scopedRows(
    scope: TriageReadScope,
    where: {
      cnpj?: string;
      companyName?: { contains: string; mode: "insensitive" };
    },
  ) {
    try {
      const sellerCode = await permittedSellerCode(scope);
      if (sellerCode === null) return [];
      const rows = await database.customer.findMany({
        where: {
          ...where,
          ...(sellerCode === undefined ? {} : { sellerCode }),
        },
        select: { erpCode: true, companyName: true, cnpj: true },
        orderBy: { erpCode: "asc" },
        take: 5,
      });
      return rows.map((row) => ({
        code: row.erpCode,
        companyName: row.companyName,
        cnpj: row.cnpj,
      }));
    } catch {
      throw new TriageCustomerLookupError();
    }
  }

  return {
    findByCnpj: (cnpj, scope) => scopedRows(scope, { cnpj }),
    searchByName: (name, scope) =>
      scopedRows(scope, {
        companyName: { contains: name, mode: "insensitive" },
      }),
  };
}
