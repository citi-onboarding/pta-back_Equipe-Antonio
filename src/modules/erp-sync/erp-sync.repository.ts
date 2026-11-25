import type { Database } from "../../shared/database/create-database.js";
import type { ErpCustomer } from "../../shared/erp/erp-client.js";

export interface StoredCustomer {
  erpCode: string;
  creditLimitCents: number;
}

function customerData(customer: ErpCustomer) {
  return {
    companyName: customer.razaoSocial,
    cnpj: customer.cnpj,
    city: customer.cidade,
    state: customer.uf,
    segment: customer.segmento,
    creditLimitCents: customer.limiteCreditoCentavos,
    sellerCode: customer.vendedor,
    registeredOn: new Date(customer.dataCadastro),
    status: customer.status,
    erpUpdatedAt: new Date(customer.atualizadoEm),
  };
}

export function createErpSyncRepository(database: Database) {
  return {
    async saveCustomers(customers: readonly ErpCustomer[]): Promise<void> {
      await database.$transaction(
        customers.map((customer) => {
          const data = customerData(customer);
          return database.customer.upsert({
            where: { erpCode: customer.codigo },
            create: { erpCode: customer.codigo, ...data },
            update: data,
          });
        }),
      );
    },
    async findCustomers(): Promise<StoredCustomer[]> {
      return database.customer.findMany({
        select: { erpCode: true, creditLimitCents: true },
        orderBy: { erpCode: "asc" },
      });
    },
  };
}
