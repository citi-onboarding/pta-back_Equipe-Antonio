import type { Database } from "../../shared/database/create-database.js";
import { databaseDateToIsoDay } from "../../shared/time/business-date.js";
import type { CustomersRepository } from "./customers.service.js";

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
        select: {
          erpCode: true,
          companyName: true,
          cnpj: true,
          city: true,
          state: true,
          sellerCode: true,
          status: true,
        },
      });
      return customers.map((customer) => ({
        code: customer.erpCode,
        companyName: customer.companyName,
        cnpj: customer.cnpj,
        city: customer.city,
        state: customer.state,
        seller: customer.sellerCode,
        status: customer.status,
      }));
    },

    async findCustomer(code, portfolio) {
      const customer = await database.customer.findFirst({
        where: { erpCode: code, ...inPortfolio(portfolio) },
        select: {
          erpCode: true,
          companyName: true,
          cnpj: true,
          city: true,
          state: true,
          segment: true,
          sellerCode: true,
          status: true,
          creditLimitCents: true,
        },
      });
      if (customer === null) {
        return null;
      }
      return {
        code: customer.erpCode,
        companyName: customer.companyName,
        cnpj: customer.cnpj,
        city: customer.city,
        state: customer.state,
        segment: customer.segment,
        seller: customer.sellerCode,
        status: customer.status,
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
