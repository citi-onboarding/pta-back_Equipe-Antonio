import type { Database } from "../../shared/database/create-database.js";
import { databaseDateToIsoDay } from "../../shared/time/business-date.js";
import type {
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

export function createCustomersRepository(
  database: Database,
): CustomersRepository {
  // A portfolio is the exact seller code. Without one, every customer is in
  // scope. The condition is part of the query, never a filter afterwards.
  const inPortfolio = (portfolio: string | undefined) =>
    portfolio === undefined ? {} : { sellerCode: portfolio };

  return {
    async findSellerCode(userId) {
      const user = await database.user.findUnique({
        where: { id: userId },
        select: { sellerCode: true },
      });
      return user?.sellerCode ?? null;
    },

    async listCustomers(portfolio) {
      const customers = await database.customer.findMany({
        where: inPortfolio(portfolio),
        select: summarySelect,
      });
      return customers.map(toSummary);
    },

    async findCustomer(code, portfolio) {
      const customer = await database.customer.findFirst({
        where: { erpCode: code, ...inPortfolio(portfolio) },
        select: { ...summarySelect, segment: true, creditLimitCents: true },
      });
      if (customer === null) {
        return null;
      }
      return {
        ...toSummary(customer),
        segment: customer.segment,
        creditLimitCents: customer.creditLimitCents,
      };
    },

    async customerExists(code) {
      const count = await database.customer.count({
        where: { erpCode: code },
      });
      return count > 0;
    },

    // The ERP status of a receivable can be stale, so only the paid date
    // decides whether it is unpaid.
    async listUnpaidReceivables(customerCode) {
      const receivables = await database.receivable.findMany({
        where: { customerCode, paidOn: null },
        select: { erpNumber: true, amountCents: true, dueOn: true },
      });
      return receivables.map((receivable) => ({
        number: receivable.erpNumber,
        amountCents: receivable.amountCents,
        dueOn: databaseDateToIsoDay(receivable.dueOn),
      }));
    },
  };
}
