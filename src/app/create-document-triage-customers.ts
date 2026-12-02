import type { DocumentTriageCustomers } from "../modules/document-triage/document-triage.service.js";
import type { TriageReadScope } from "../modules/document-triage/document-triage.repository.js";
import type { Database } from "../shared/database/create-database.js";

const MAX_MATCHES = 5;

function onlyDigits(text: string): string {
  return text.replace(/\D/g, "");
}

// Without case and without accents, as the customer search of the portal does.
function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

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

  // `matches` narrows the rows in memory, after the portfolio filter, so the
  // limit has to come after it too.
  async function scopedRows(
    scope: TriageReadScope,
    matches: (row: { companyName: string; cnpj: string }) => boolean,
  ) {
    try {
      const sellerCode = await permittedSellerCode(scope);
      if (sellerCode === null) return [];
      const rows = await database.customer.findMany({
        where: sellerCode === undefined ? {} : { sellerCode },
        select: { erpCode: true, companyName: true, cnpj: true },
        orderBy: { erpCode: "asc" },
      });
      return rows
        .filter(matches)
        .slice(0, MAX_MATCHES)
        .map((row) => ({
          code: row.erpCode,
          companyName: row.companyName,
          cnpj: row.cnpj,
        }));
    } catch {
      throw new TriageCustomerLookupError();
    }
  }

  return {
    // The CNPJ is stored as the ERP sent it, with or without punctuation, so it
    // is compared by its digits, as the customers module does. Its rows are the
    // portfolio of the caller, which is what a seller may see.
    findByCnpj: (cnpj, scope) => {
      const digits = onlyDigits(cnpj);
      // Text without a digit matches nothing, never every customer.
      if (digits.length === 0) return Promise.resolve([]);
      return scopedRows(scope, (row) => onlyDigits(row.cnpj) === digits);
    },
    searchByName: (name, scope) => {
      const needle = normalizeText(name);
      return scopedRows(scope, (row) =>
        normalizeText(row.companyName).includes(needle),
      );
    },
  };
}
